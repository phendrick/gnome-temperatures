# Temperatures (GNOME Shell Quick Settings Extension)

A native GNOME Shell Quick Settings tile (`QuickMenuToggle` + `SystemIndicator`) that displays CPU, GPU, storage, memory, motherboard, and other hardware temperature sensors on demand.

## Features

- **Zero background polling**: Reads `/sys/class/hwmon` (with optional `nvidia-smi` and `/sys/class/thermal` fallbacks) asynchronously only when you expand the widget or click **Refresh**.
- **Native GNOME Quick Settings UI**: Built in GJS/ESM using GNOME Shell's `QuickMenuToggle`, `SystemIndicator`, `PopupMenu`, and `St` widgets—the same stack and patterns used by GNOME's built-in Quick Settings and extensions like Caffeine and TDP Control.
- **Clean hardware categorization**: Automatically groups sensors under CPU, GPU (including multi-GPU setups with PCI model lookup), Storage (with drive model names), Memory, Motherboard, and Other, with tabular numerals and warm/hot temperature highlights.

## Usage

```bash
# Test sensor discovery directly via GJS
make test

# Pack and install into ~/.local/share/gnome-shell/extensions/
make install

# Enable the extension (on Wayland, log out and back in first if GNOME Shell hasn't indexed the new UUID yet)
make enable
```
