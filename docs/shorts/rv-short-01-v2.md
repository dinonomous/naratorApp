# Short 01 v2: "The guy raising the end of the world has no idea what he's doing"

Rewrite of `rv-short-01.md` after feedback on v1: the voice was too flat, the SFX didn't fit, it wasn't hooky
enough, it showed full panels, and it named the series.

- **Voice:** ElevenLabs (v3 audio tags), not Kokoro, so the Kokoro pacing rules don't apply. Delivery carries the jokes.
- **Pictures:** each panel's **video frame** (`trim_bbox`; every panel used here has one, most already 9:16), not the full panel.
- **The series is never named** in voice, captions or end card. It ends on the channel CTA.
- **Music:** trending track(s) supplied by the user. Cuts and hits get re-timed to its beats and drop.

## Transcript for ElevenLabs (paste as is)

> [ominous, low] In ten years... this little girl wipes out *hundreds of thousands* of people.
> [beat] [deadpan] And the guy raising her? [sighs] Has absolutely no idea what he's doing.
>
> [fast, casual] Quick rewind. Office worker. Seventy-eight-hour weeks. Dies... wakes up rich. Feasts. Maids. Bubble baths. [laughs softly] Can't read a single word, but honestly? Living the dream.
>
> Then a maid says his last name. [pause] [horrified whisper] Pallatio.
>
> [building] He knows that name. It's from the game he wasted years on... and the Pallatios are the FIRST family the final bosses wipe off the map.
> [sarcastic] He's not the hero. He's the side villain... with a ten-year expiry date.
>
> [sighs] So he does the only sane thing. [smug] He adopts the final bosses. While they're still kids.
> [beat] [deadpan] Tiny problem. Zero powers.
>
> [serious, quieter] Boss number one. A silver-haired girl, chained in a lab... strong enough to break out. She just... doesn't.
> [dramatic] The future Sin of Wrath.
>
> [smug, mysterious] He leaves her there, and says, "It's not yet time." [whispers] He made that up on the spot.
> [cheerful] Then he sends her a nice little letter. Just checking in!
>
> [tense, slow] She reads it. [pause] Her hair starts... floating. [cold] "Why didn't he want me by his side?"
> [fast, rising] The air turns red. His knight can't breathe. [panicked] "H-he said it's not yet time!"
>
> [long pause] [soft, unsettling] And she... melts. To her, that letter is a secret promise. [whispers] Her devotion? Borders on terrifying.
>
> [light, amused] Meanwhile... he's asleep. Very proud of himself. [deadpan] One down. Four final bosses to go.
>
> [normal] Full recap's on my channel. Link in description.

**ElevenLabs settings:** v3 model. Stability on *Creative* or *Natural* (Robust flattens the tags). Pick a young
male narrator with a dry, wry read; keep one voice for the whole take, including the quoted lines. Generate it
**as one take** (or 3 chunks split at blank lines) so the pacing carries through, and export WAV/MP3 at 44.1 kHz or
higher. Don't speed it up afterwards: I align the actual audio and cut to it, so any length works (target ~60–70 s).
If "Pallatio" comes out wrong, respell it `Pa-LAH-tee-oh` in that line only.

## Shot plan (frames, ch1 `panel_index`)

| Line | Panels → | Motion | Hit |
|---|---|---|---|
| "In ten years… this little girl" | p63 (chained, red eye) | slow push-in | — |
| "*hundreds of thousands*" | **p68** (monster Wrath) | snap + flash + shake | first hit (beat) |
| "And the guy raising her?" | p9 (Alan sweating at the desk) | push | — |
| "Has absolutely no idea…" | p9 hold | hold | comedic sting |
| "Quick rewind…" | p31 (office worker, console) → p16 (feast) → p18 (bath) → p13 (upside-down book) | quick cuts on beats | rewind swish |
| "Then a maid says his last name" | p22 | push | — |
| "Pallatio." | p23 | snap + flash | hit |
| "He knows that name…" | p28 → p34 (sins cascade, tall frame) | push → pan down | — |
| "FIRST family… wipe off the map" | p36 | pan down | thud |
| "side villain… expiry date" | p40 | pull back | — |
| "only sane thing" | p47 | push | — |
| "He adopts the final bosses" | p48 | snap | — |
| "While they're still kids." | p7 (the five, frame 779×1412) | push onto Yutia | hit |
| "Tiny problem. Zero powers." | p50 (frame keeps the HAS ZERO POWERS tag) | hold | buzzer |
| "Boss number one…" | p62 → p63 | pan → push | — |
| "The future Sin of Wrath." | p87 (horned, fanged, "IT'S TOO LATE") | snap + flash | **drop builds here** |
| "It's not yet time." / "made that up" | p72 → p73 (Evan baffled) | push → hold | — |
| "nice little letter… Just checking in!" | p76 → p80 (Alan at the window, doubtful) | push | — |
| "She reads it…" | p94 → p96 | slow push | riser starts |
| "Her hair starts… floating" / "Why didn't he want me…" | p98 | push up | — |
| "The air turns red" | p99 (frame excludes the ASURASCANS tag) | shake | — |
| "His knight can't breathe" | **p100** (slit eye) | snap + flash | **DROP** |
| "H-he said it's not yet time!" | p102 | hold | music cuts out |
| "And she… melts" | p103 | slow push | music back, soft |
| "Her devotion? Borders on terrifying." | p106 | push up to the grin | heartbeat |
| "Meanwhile… he's asleep" / "One down…" | p108 → p109 | push → hold | — |
| "Full recap's on my channel…" | p7 (the five) | slow push | outro hit |

Captions as before (all caps, 1–3 words, active word yellow), red on **HUNDREDS OF THOUSANDS**, **PALLATIO**, **ZERO
POWERS**, **SIN OF WRATH**, **TERRIFYING**. ElevenLabs tags are stripped from captions. End card text: **FULL RECAP
ON MY CHANNEL · LINK IN DESCRIPTION**.

## Music: what to send me

The reel goes comedy (first ~25 s) → creepy reveal → payoff. One track that **starts restrained and drops
hard** fits best: the drop lands on p100 (the eye).

1. **"Montagem Alquimia"**: currently the most-used phonk in edits. Use the slowed version if there's a choice.
2. **"Cósmico (slowed)"** or **"Montagem Dauntless (slowed)"**: alternatives with the same heavy-bass drop.
3. Optional second track for the comedy half (only if you want a hard switch): anything light and plucky.
   Otherwise I run the phonk's intro under the comedy.

Send the files and I'll find the beats, the build and the drop (onset and energy analysis with ffmpeg), then move the
cuts onto beats and line the drop up with the eye.

## SFX: what to send me (or say "skip")

The synthesized SFX in v1 didn't fit. Edits in this niche use meme and anime sounds, sparingly. Free (Pixabay /
Freesound CC0, search these names): **vine boom**, **anime wow / sparkle**, **record scratch** (for "Quick rewind"),
**dun dun dun** (for "Pallatio"), **error buzzer**, **deep cinematic boom**, **heartbeat**, **whoosh transition**,
**suspense riser**. About 8 hits in the whole reel; the music drop does the rest.

## Post copy (no series name)

> He's raising the 5 kids who end the world… and has NO idea what he's doing 💀 Full recap on my channel, link in bio
> #manhwa #manhwarecommendation #webtoon #manhwarecap #isekai #anime #villain
