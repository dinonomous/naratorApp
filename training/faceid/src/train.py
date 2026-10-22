"""The training loop: PK batches, supervised contrastive or ArcFace loss, EMA weights, a val score every epoch."""
import json
import math
import time

import torch
import torch.nn.functional as F

from .common import log
from .data import CharacterBatches, Faces, eval_transform, loader, train_transform
from .model import ArcHead, embed, load_encoder, metrics, param_groups, supcon, trainable_state


def train(cfg: dict, parts: dict, out) -> None:
    t = cfg["train"]
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    torch.manual_seed(cfg["seed"])
    model = load_encoder(cfg).to(device)
    groups = param_groups(model, cfg)
    ema = trainable_state(model)  # the EMA of exactly the encoder weights that train

    ds = Faces(parts["train"], train_transform(cfg))
    head, frozen_epochs = None, 0
    if t["loss"] == "arcface":
        a = cfg["arcface"]
        head = ArcHead(len(set(ds.ids)), model.config.projection_dim, a["margin"], a["scale"]).to(device)
        groups.append({"params": list(head.parameters()), "lr": a["head_lr"], "head": True})
        frozen_epochs = a["head_only_epochs"]
    opt = torch.optim.AdamW(groups, weight_decay=t["weight_decay"], betas=(0.9, 0.98), eps=1e-6)
    steps = t.get("steps_per_epoch") or len(ds) // (t["characters_per_batch"] * t["images_per_character"])
    dl = loader(ds, cfg, CharacterBatches(ds, cfg, steps))
    val = loader(Faces(parts["val"], eval_transform()), cfg)
    total = steps * t["epochs"]
    base = [g["lr"] for g in opt.param_groups]
    scaler = torch.amp.GradScaler(enabled=device.type == "cuda")

    def score() -> dict:
        """Val metrics of the EMA weights (the live weights are put back afterwards)."""
        live = trainable_state(model)
        model.load_state_dict(ema, strict=False)
        m = metrics(*embed(model, val, device))
        model.load_state_dict(live, strict=False)
        return m

    history, epoch0, best = [], 0, -1.0
    last = out / "last.pt"
    if last.exists():
        ck = torch.load(last, map_location=device)
        model.load_state_dict(ck["live"], strict=False)
        ema, epoch0, history, best = ck["ema"], ck["epoch"], ck["history"], ck["best"]
        if head is not None:
            head.load_state_dict(ck["head"])
        opt.load_state_dict(ck["opt"])
        log(f"resumed after epoch {epoch0}")
    else:
        history.append({"epoch": 0, **score()})  # the stock model: the number every later epoch is read against
        log(f"stock {history[-1]}")

    start = time.time()
    for epoch in range(epoch0 + 1, t["epochs"] + 1):
        if (time.time() - start) / 3600 > t["session_hours"]:
            log("session time: stopping; push again to resume")
            break
        model.train()
        seen, loss_sum = 0, 0.0
        for i, (x, y) in enumerate(dl):
            step = (epoch - 1) * steps + i
            w = t["warmup_steps"]
            decay = 1.0 if step < w else 0.5 * (1 + math.cos(math.pi * (step - w) / max(1, total - w)))
            for g, lr in zip(opt.param_groups, base):
                # the encoder's own warm-up starts when it is unfrozen, not at step 0
                g["lr"] = lr * decay * min(1.0, max(0, step if g.get("head") else step - frozen_epochs * steps) / w)
            # While the classifier settles the encoder is not just held at lr 0: no gradient reaches it at all,
            # so its optimizer state is not built from a random classifier's gradients (and the epoch is cheaper).
            with torch.set_grad_enabled(epoch > frozen_epochs), torch.autocast(device.type, enabled=device.type == "cuda"):
                z = F.normalize(model(pixel_values=x.to(device, non_blocking=True)).image_embeds.float(), dim=1)
            y = y.to(device)
            loss = head(z, y) if head is not None else supcon(z, y, t["temperature"])
            opt.zero_grad(set_to_none=True)
            scaler.scale(loss).backward()
            scaler.step(opt)
            scaler.update()
            with torch.no_grad():
                for name, p in model.named_parameters():
                    if p.requires_grad:
                        ema[name].mul_(t["ema"]).add_(p.detach(), alpha=1 - t["ema"])
            loss_sum += loss.item()
            seen += 1
            if i % 100 == 0:
                log(f"epoch {epoch} step {i}/{steps} loss {loss_sum / seen:.3f}")
        history.append({"epoch": epoch, "loss": loss_sum / max(1, seen), **score()})
        log(f"{history[-1]}")
        if history[-1]["nearest"] > best:
            best = history[-1]["nearest"]
            torch.save(ema, out / "best.pt")
        torch.save({"live": trainable_state(model), "ema": ema, "head": head.state_dict() if head is not None else None, "opt": opt.state_dict(), "epoch": epoch, "history": history, "best": best}, last)
        (out / "history.json").write_text(json.dumps(history, indent=1))
