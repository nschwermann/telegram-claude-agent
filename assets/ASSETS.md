# Foundry Bot — Asset Manifest

Brand/design assets for the build. Source of truth for branding lives in the owner's vault; these are
working copies.

## Assets

| File | What it is | Notes |
|------|-----------|-------|
| `avatar.png` | Foreman Brokk bot avatar (1024×1024, square) | Generated 2026-06-30 via **Nano Banana Pro** (`gemini-3-pro-image-preview`). Set in @BotFather. |
| `bot-copy.md` | BotFather profile copy — About / Description / commands | In Brokk's voice; paste into @BotFather. |

## Avatar

Foreman Brokk — grizzled-but-friendly dwarven foundry foreman: hard hat, braided grey beard, leather
apron, clipboard + hammer, molten-metal glow behind. **Square, full-bleed, no built-in ring** — Telegram
applies the circular crop itself, so a baked-in ring would fight it. Bold clean vector mascot style,
molten-orange and ember-red on a charcoal-and-steel palette.

Prompt basis (adapted from the PRD Identity box; square/no-ring for the avatar crop):
> Square mascot illustration of a stout, grizzled-but-friendly dwarven foundry foreman — big braided
> beard, leather apron, hard hat pushed back, a small clipboard in one hand and a hammer in the other;
> glowing foundry with molten-metal pour and drifting sparks behind; bold clean vector mascot style,
> molten-orange and ember-red on a charcoal-and-steel palette; head-and-shoulders bust centered and
> filling the frame, background edge-to-edge, no circular frame/border/vignette, no text.

To regenerate (uses the `nano-banana` skill):
```bash
export GEMINI_API_KEY="$(op read op://<vault>/<item>/<field>)"
export NANOBANANA_MODEL=gemini-3-pro-image-preview   # Nano Banana Pro
export GEMINI_CLI_TRUST_WORKSPACE=true
gemini --yolo --skip-trust "/generate '<prompt above>' --count=3 --format=separate"
```

_Format: `filename` — what it is — notes._
