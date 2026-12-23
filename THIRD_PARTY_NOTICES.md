# Third-party notices

Pixelpush is released under the MIT License (see [LICENSE](LICENSE)). It also contains
work by other authors, used under their own open-source licenses. Those licenses ask
for the notices below to travel with every copy of the software, so `npm run package`
copies this file and the [`licenses/`](licenses) folder into each release zip.

## At a glance

| Component | Used for | License | Full text |
| --- | --- | --- | --- |
| Handle (Tonkotsu AI) | Parts of the element inspector, style editor and side panel | MIT | [Notice](#inspector-style-editor-and-side-panel-core) |
| Impeccable (Paul Bakaus) | The design-audit detector and its rule catalog | Apache-2.0 | [Notice](#design-audit-detector) and [`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt) |
| React, React DOM and Scheduler | Side panel UI, compiled into `panel.js` | MIT | [Notice](#react-react-dom-and-scheduler-mit) |
| Lucide icons (with portions from Feather) | Side panel icons, compiled into `panel.js`; the icon paths in `capture/icons.js` and the capture overlay | ISC, with portions under MIT | [Notice](#lucide-icons-isc-with-portions-under-mit) |
| WXT runtime | Runtime used by the service worker and both content scripts | MIT | [Notice](#wxt-runtime-mit) |
| Tailwind CSS | Utility classes in `extension/panel/tailwind.css` | MIT | [Notice](#tailwind-css-mit) |
| Instrument Sans | Panel text font | SIL OFL 1.1 | [`licenses/OFL-1.1-Instrument-Sans.txt`](licenses/OFL-1.1-Instrument-Sans.txt) |
| JetBrains Mono | Panel code and label font | SIL OFL 1.1 | [`licenses/OFL-1.1-JetBrains-Mono.txt`](licenses/OFL-1.1-JetBrains-Mono.txt) |
| Ponytail 5.4.0 (DietrichGebert) | Coding-agent skills in `.claude/skills/`, `.agents/skills/` and `.agents/rules/ponytail.md`; not in the extension or release zip | MIT | `.claude/skills/ponytail/LICENSE` in the repository |

Everything else in this repository, including the Pixelpush panel design layer
(`extension/panel/pixelpush.css`), the brand files in `brand/`, the helper scripts and
the documentation, is original work released under the [MIT License](LICENSE). The
bundled files under `extension/` are compiled and minified, so the table lists what is
inside them. The sections below carry the notice text each license requires.

## Inspector, style editor and side panel core

Parts of the element inspector, style editor and side panel are derived from Handle.

```text
Copyright 2026 Tonkotsu AI, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Design-audit detector

`extension/audit/detect.js` and its rule catalog `extension/audit/antipatterns.json`
are derived from Impeccable and licensed under the Apache License, Version 2.0. The
full license text is in [`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt).
`detect.js` also carries its own `Copyright (c) 2026 Paul Bakaus` header.

```text
Copyright 2025 Paul Bakaus

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

Changes from the upstream source: when the detector was first vendored into the
extension, its Impeccable-specific identifiers (CSS classes, data attributes, message
sources, window globals and console prefixes) were renamed, and Pixelpush rewrote the
header comment of `detect.js`. Pixelpush has since changed the detector: it scrolls
the page before scanning, builds a page digest for the optional AI review, runs the
copy and broken-image rules that the browser build declared but never ran, adds 26
rules to the catalog, and parses modern CSS colour spaces. Those additions are
original Pixelpush code, offered under the same Apache License, Version 2.0 as the
file they live in. Ideas and thresholds for the added rules were taken from public
projects and documents, and no code or text was copied from them. The research record
behind those choices was removed from the repository and remains in its git history.
The upstream NOTICE file only covers platform reference documents that Pixelpush does
not include, so none of its notices apply here.

## Libraries compiled into the bundles

The side panel (`extension/panel/panel.js` and `extension/panel/tailwind.css`), the
page inspector (`extension/content-scripts/inspector.js`), the audit bridge
(`extension/content-scripts/audit.js`) and the service worker (`extension/background.js`)
are compiled bundles that include the libraries below.

### React, React DOM and Scheduler (MIT)

```text
MIT License

Copyright (c) Meta Platforms, Inc. and affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Lucide icons (ISC, with portions under MIT)

```text
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2026 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2026.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The MIT License (MIT) (for portions derived from Feather)

Copyright (c) 2013-2026 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### WXT runtime (MIT)

Used by `extension/background.js`, `extension/content-scripts/inspector.js` and
`extension/content-scripts/audit.js`.

```text
MIT License

Copyright (c) 2023 Aaron

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Tailwind CSS (MIT)

`extension/panel/tailwind.css` is generated by Tailwind CSS and contains its preflight
reset, default theme values and utilities.

```text
MIT License

Copyright (c) Tailwind Labs, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Fonts

The side panel ships two typefaces in `extension/panel/fonts/`, both under the SIL Open
Font License 1.1. Each license, with its copyright line, is in `licenses/`.

| File | Typeface | Copyright | License text |
| --- | --- | --- | --- |
| `instrument-sans.woff2` | Instrument Sans (Latin, variable weight) | Copyright 2022 The Instrument Sans Project Authors | [`licenses/OFL-1.1-Instrument-Sans.txt`](licenses/OFL-1.1-Instrument-Sans.txt) |
| `jetbrains-mono.woff2` | JetBrains Mono (Latin, variable weight) | Copyright 2020 The JetBrains Mono Project Authors | [`licenses/OFL-1.1-JetBrains-Mono.txt`](licenses/OFL-1.1-JetBrains-Mono.txt) |

The files are the unmodified Latin subsets published by Fontsource, renamed for the
extension. The fonts are not sold on their own.

## Keeping this file current

Add an entry here, and a license file in [`licenses/`](licenses) when the license needs
one, whenever a release bundles new third-party code, a library, a font or an icon set.
`npm run verify` checks only that `LICENSE`, this file and `licenses/Apache-2.0.txt`
exist, and that every `.woff2` font has an OFL license file and a mention in this file.
It cannot see what is compiled into the minified bundles, so a new library has to be
added by hand.
