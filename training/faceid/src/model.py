"""The encoder, what trains in it, the loss, and the numbers a checkpoint is judged by."""
import math

import torch
import torch.nn.functional as F


def load_encoder(cfg: dict):
    """CLIP's vision tower + projection: pixel_values -> image_embeds, the shipped vision_model.onnx's contract."""
    from transformers import CLIPVisionModelWithProjection

    return CLIPVisionModelWithProjection.from_pretrained(cfg["base_model"])


def param_groups(model, cfg: dict) -> list[dict]:
    """Freeze everything, then open the last `train_blocks` blocks, the final norm and the projection.
    The top gets `lr`; each block below it gets `layer_decay` times the one above (FT-CLIP)."""
    t = cfg["train"]
    for p in model.parameters():
        p.requires_grad = False
    blocks = model.vision_model.encoder.layers
    groups = [{"params": [*model.visual_projection.parameters(), *model.vision_model.post_layernorm.parameters()], "lr": t["lr"]}]
    for depth, block in enumerate(reversed(blocks[len(blocks) - t["train_blocks"]:]), start=1):
        groups.append({"params": list(block.parameters()), "lr": t["lr"] * t["layer_decay"] ** depth})
    for g in groups:
        for p in g["params"]:
            p.requires_grad = True
    return groups


def trainable_state(model) -> dict:
    return {k: v.detach().clone() for k, v in model.named_parameters() if v.requires_grad}


def supcon(z: torch.Tensor, y: torch.Tensor, temperature: float) -> torch.Tensor:
    """Supervised contrastive loss on unit vectors: every other face of the same character is a positive,
    every face of another character a negative. Pulling alone would collapse; this pushes too."""
    sim = (z @ z.T).float() / temperature
    eye = torch.eye(len(y), dtype=torch.bool, device=z.device)
    sim = sim.masked_fill(eye, -1e9)
    pos = (y[:, None] == y[None, :]) & ~eye
    logp = sim - torch.logsumexp(sim, dim=1, keepdim=True)
    return -((logp * pos).sum(1) / pos.sum(1).clamp(min=1)).mean()


class ArcHead(torch.nn.Module):
    """ArcFace: one unit vector per training character; the true character's angle is widened by `margin`
    before the softmax, so its faces must sit well inside their own cluster. Used for training only."""

    def __init__(self, classes: int, dim: int, margin: float, scale: float):
        super().__init__()
        self.weight = torch.nn.Parameter(torch.randn(classes, dim) * 0.01)
        self.margin, self.scale = margin, scale

    def forward(self, z: torch.Tensor, y: torch.Tensor) -> torch.Tensor:
        cos = (z.float() @ F.normalize(self.weight, dim=1).T).clamp(-1 + 1e-7, 1 - 1e-7)
        own = cos.gather(1, y[:, None])
        # Past pi - margin the widened angle would wrap round and score HIGHER; there the penalty is linear instead.
        target = torch.where(own > math.cos(math.pi - self.margin), torch.cos(torch.acos(own) + self.margin), own - self.margin * math.sin(self.margin))
        return F.cross_entropy(self.scale * cos.scatter(1, y[:, None], target), y)


@torch.no_grad()
def embed(model, dl, device) -> tuple[torch.Tensor, torch.Tensor]:
    model.eval()
    zs, ys = [], []
    for x, y in dl:
        with torch.autocast(device.type, enabled=device.type == "cuda"):
            zs.append(F.normalize(model(pixel_values=x.to(device)).image_embeds.float(), dim=1).cpu())
        ys.append(y)
    return torch.cat(zs), torch.cat(ys)


def far_threshold(scores: torch.Tensor, far: float = 0.01) -> float:
    """The score only `far` of these (wrong) candidates reach."""
    if len(scores) > 2_000_000:
        scores = scores[torch.randperm(len(scores))[:2_000_000]]
    return torch.quantile(scores, 1 - far).item()


def metrics(z: torch.Tensor, y: torch.Tensor) -> dict:
    """On held-out characters, centred like the app (faceVector.centreVector):
    nearest:  the nearest OTHER face is the same character (what the kNN matcher needs);
    same@1%:  share of same-character pairs scoring above what only 1% of different-character pairs reach;
    named / known@1%: half the characters are enrolled with 4 references each. `named` = their other faces
              matched to the right one; `known@1%` = that, at the score only 1% of the un-enrolled half reach."""
    z = F.normalize(z - z.mean(0, keepdim=True), dim=1)
    sim = z @ z.T
    n = len(y)
    off = ~torch.eye(n, dtype=torch.bool)
    same = (y[:, None] == y[None, :]) & off
    nearest = (y[sim.masked_fill(~off, -2).argmax(1)] == y).float().mean().item()
    thr = far_threshold(sim[~same & off])
    out = {"nearest": nearest, "same@1%": (sim[same] > thr).float().mean().item()}

    chars = y.unique().tolist()
    enrolled = chars[::2]
    refs, queries = [], []
    for c in chars:
        idx = (y == c).nonzero().flatten().tolist()
        if c in enrolled:
            refs.append(F.normalize(z[idx[:4]].mean(0), dim=0))
            queries += [(i, c) for i in idx[4:]]
    gallery = torch.stack(refs)
    q = torch.tensor([i for i, _ in queries])
    truth = torch.tensor([enrolled.index(c) for _, c in queries])
    best, who = (z[q] @ gallery.T).max(1)
    known = set(enrolled)
    strangers = torch.tensor([i for i in range(n) if y[i].item() not in known])
    thr = far_threshold((z[strangers] @ gallery.T).max(1).values) if len(strangers) else -1.0
    out["named"] = (who == truth).float().mean().item()
    out["known@1%"] = ((who == truth) & (best > thr)).float().mean().item()
    return out


if __name__ == "__main__":  # python -m src.model: the two losses on toy clusters
    torch.manual_seed(0)
    y = torch.arange(8).repeat_interleave(4)
    centres = F.normalize(torch.randn(8, 16), dim=1)
    tight, loose = F.normalize(centres[y] + 0.05 * torch.randn(32, 16), dim=1), F.normalize(torch.randn(32, 16), dim=1)
    assert supcon(tight, y, 0.07) < supcon(loose, y, 0.07), "supcon must prefer clustered characters"
    head = ArcHead(8, 16, margin=0.3, scale=30)
    opt = torch.optim.Adam(head.parameters(), lr=0.05)
    first = head(tight, y).item()
    for _ in range(200):
        opt.zero_grad()
        head(tight, y).backward()
        opt.step()
    assert head(tight, y).item() < 0.1 < first, "the ArcFace head must learn separable characters"
    assert (F.normalize(head.weight, dim=1) @ centres.T).argmax(1).tolist() == list(range(8)), "each class vector lands on its character"
    far = ArcHead(2, 3, margin=0.3, scale=30)  # both faces are at right angles to class 1; only their angle to class 0 differs
    far.weight.data = torch.tensor([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
    assert far(torch.tensor([[-1.0, 0.0, 0.0]]), torch.tensor([0])) > far(torch.tensor([[-0.9, 0.0, 0.436]]), torch.tensor([0])), "no wrap-round past pi - margin"
    print("model self-check ok")
