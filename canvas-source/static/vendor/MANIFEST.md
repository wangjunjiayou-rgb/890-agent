# Local Vendor Assets

This folder contains third-party assets mirrored locally so the app can load without CDN access.

## JavaScript

- `elkjs/0.9.3/` contains the unmodified layout API, web worker, and EPL-2.0 license used to arrange the smart canvas. [Official distribution](https://registry.npmjs.org/elkjs/-/elkjs-0.9.3.tgz) · [Corresponding source code](https://github.com/kieler/elkjs/tree/0.9.3)
- `js/tailwindcss-cdn.js`: local mirror of `https://cdn.tailwindcss.com`
- `js/lucide.js`: local mirror of `https://unpkg.com/lucide@latest`
- `js/three-0.160.0.module.js`: local mirror of `https://unpkg.com/three@0.160.0/build/three.module.js`
- `js/ag-psd-31.0.2.js`: official `dist/bundle.js` from `https://registry.npmjs.org/ag-psd/-/ag-psd-31.0.2.tgz`, loaded locally on PSD export. SHA-256: `1df9691925fbd64bdc9f7e3e74a42733cc443ecee770df996f2349a7102c0fe6`. Includes base64-js 1.5.1 and pako 2.1.0; no customer Node or npm runtime is required.

## Director model import

The director imports mesh formats in a local worker using the [assimpjs 0.0.10 distribution](https://registry.npmjs.org/assimpjs/-/assimpjs-0.0.10.tgz). The JavaScript, WebAssembly and both project licenses are under `assimpjs/0.0.10/`. Gaussian point clouds use [GaussianSplats3D 0.4.7](https://github.com/mkkellogg/GaussianSplats3D) under `gaussian-splats-3d/0.4.7/` with its MIT license. Its ES module imports the bundled Three.js r160.

## Character landmarks

The character studio uses MediaPipe Tasks Vision 0.10.21 for offline still-image landmarks. The ESM bundle and universal WASM runtime come from the [official npm package](https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-0.10.21.tgz). The two unchanged task bundles are [Face Landmarker v1](https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task) and [Pose Landmarker Lite v1](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task). The SDK license is included in `mediapipe-vision/0.10.21/LICENSE.txt`.

Skin whitening loads Google's unmodified Selfie Multiclass Segmenter on first use. The same local WASM runtime handles the model. The 16,371,837-byte file has SHA-256 `c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0` and uses Apache License 2.0, included in `mediapipe-vision/0.10.21/LICENSE.txt`. [Google v1 weights](https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite) · [Model card and license](https://huggingface.co/litert-community/MediaPipe-ImageSegmenter-Selfie-Multiclass)

## PSD export licenses

- `licenses/ag-psd-31.0.2-LICENSE.txt`: MIT.
- `licenses/base64-js-1.5.1-LICENSE.txt`: MIT.
- `licenses/pako-2.1.0-LICENSE.txt`: MIT and Zlib.

These license files are included explicitly in the customer update file rules. Only the runtime bundle is mirrored; upstream sample artwork and development dependencies are not included.

## CSS

- `css/fonts.css`: local `@font-face` declarations used by all pages.

## Fonts

- `fonts/inter-5.ttf`: Inter 300
- `fonts/inter-4.ttf`: Inter 400
- `fonts/inter-3.ttf`: Inter 500
- `fonts/inter-2.ttf`: Inter 600
- `fonts/inter-1.ttf`: Inter 800
- `fonts/jetbrains-mono-7.ttf`: JetBrains Mono 400
- `fonts/jetbrains-mono-6.ttf`: JetBrains Mono 700
- `fonts/space-grotesk-9.ttf`: Space Grotesk 300
- `fonts/space-grotesk-10.ttf`: Space Grotesk 500
- `fonts/space-grotesk-8.ttf`: Space Grotesk 700
