# 890 Agent icons

The contours in `prod/logo.svg` follow the original 890 artwork. The black rounded tile carries a white-to-silver mark with a lightly beveled edge across the desktop and web app. Equivalent foreground and background layers in each channel's Apple Icon Composer project supply the layered Apple artwork.

Run `vp run icons:export` to render the Windows multi-resolution ICO, macOS icon with a 100-pixel inset on a 1024-pixel canvas, mobile launcher assets, and public web icons. Run `vp run icons:check` to compare all tracked renditions against their source. Both commands use the workspace Sharp dependency and can run on Windows or macOS.

The Android adaptive foreground and notification silhouette have separate safe areas. Run `vp run icons:export:android` to regenerate only the Android assets.
