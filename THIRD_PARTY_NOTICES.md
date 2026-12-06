# Third-party notices

7Shell itself is licensed under the Apache License 2.0 (see `LICENSE`). The build also includes
third-party components licensed under the MIT License, the Apache License 2.0, or a compatible
permissive license. Every such component is recorded here when it is introduced — with its name, its
license and, where the license asks for it, its copyright notice.

## Source code derived from MIT-licensed work

Two files in this repository contain code derived from an MIT-licensed terminal-snapshot module by
jinpy.he: a set of pure functions that truncate and redact terminal output before it is handed to a
model, and that module's test suite. The derivation is a port rather than a copy: the functions were
rewritten in this project's TypeScript style, renamed, re-documented for the constraints this build
has, and extended — but the redaction rules, their order, and the shape of the pipeline come from the
original.

| File here                                                | What it derives from                                                                                                    | How it was changed                                                                                                                                                                                                                                 |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/lib/assistant/terminalContext.ts`      | The original module's tail-truncation, redaction, snapshot and escape-stripping functions, and its redaction rule table | Renamed to the names this project uses; comments rewritten for this codebase; added `prepareTerminalContext` (the whole pipeline plus the request's character budget) and `countLines`; no product-, plan- or issue-specific text was carried over |
| `apps/desktop/src/lib/assistant/terminalContext.spec.ts` | The original module's test suite                                                                                        | Test names rewritten as statements; added cases for the request budget, the line bound, the idempotence of redaction, and a short option that must not be redacted; the assertions on the original behaviour are kept                              |

Copyright (c) 2026 jinpy.he

### MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

This file is the inclusion the license asks for: the copyright notice above and this permission
notice travel with every copy of the derived files, and both derived files name it in their header.

## File-type icons

The SVG drawings under `apps/desktop/src/assets/file-icons/material` are copied from
[Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme), MIT
licensed, through Iconify. The browser inlines them and sizes them by the row; the mapping from a
file name or extension to a drawing lives in `apps/desktop/src/lib/files/icons.ts`.

Copyright (c) 2025 Material Extensions

### MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Fonts

Two typefaces travel in the bundle, under `apps/desktop/src/assets/fonts/`, declared by the
`@font-face` blocks at the top of `apps/desktop/src/styles/globals.css`. Both are the upstream
variable cuts, subset to `latin` and `latin-ext` by Google Fonts' own subsetting pipeline and taken
from the `fonts.gstatic.com` files the Google Fonts CSS points at. The subsets are the files as
delivered rather than re-cut here: no glyph was added, removed or altered, so no reserved name is
being claimed by a modified version.

Both are licensed under the SIL Open Font License 1.1, reproduced in full at the end of this
section. Neither file may be sold on its own, and each must travel under this license.

| File here | What it is | Where it came from |
|---|---|---|
| `apps/desktop/src/assets/fonts/inter-latin.woff2`<br>`apps/desktop/src/assets/fonts/inter-latin-ext.woff2` | Inter, variable, weights 100–900 | `fonts.gstatic.com/s/inter/v20/` — the `latin` and `latin-ext` sources of the `family=Inter:wght@100..900` request |
| `apps/desktop/src/assets/fonts/jetbrains-mono-latin.woff2`<br>`apps/desktop/src/assets/fonts/jetbrains-mono-latin-ext.woff2` | JetBrains Mono, variable, weights 100–800 | `fonts.gstatic.com/s/jetbrainsmono/v24/` — the `latin` and `latin-ext` sources of the `family=JetBrains+Mono:wght@100..800` request |

Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)

Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)

### SIL Open Font License, Version 1.1

SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.

## CodeMirror

The file editor is built on [CodeMirror 6](https://codemirror.net/), MIT licensed. It is used as a
package rather than vendored: the editor's surface lives in `apps/desktop/src/components/files/`,
and the packages pulled in are `codemirror`, `@codemirror/state`, `@codemirror/view`,
`@codemirror/commands`, `@codemirror/search`, `@codemirror/language`, `@codemirror/lang-json`,
`@codemirror/lang-yaml` and `@codemirror/legacy-modes`. No source from any of them is copied into
this repository.

Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others

## Text editing

The built-in text editors use CodeMirror 6 (`@codemirror/state`, `@codemirror/view`,
`@codemirror/commands`, and `@codemirror/language`), distributed under the MIT License.
The exact versions and their dependencies are recorded in `pnpm-lock.yaml`.

The following MIT-licensed dependencies are included with the editor and are covered by the same
permission notice below:

| Package | Copyright notice |
| --- | --- |
| `@codemirror/streamparser` | Copyright (C) 2018-2021 by Marijn Haverbeke and others |
| `@lezer/common`, `@lezer/highlight`, `@lezer/lr`, `style-mod` | Copyright (C) 2018 by Marijn Haverbeke and others |
| `@marijn/find-cluster-break` | Copyright (C) 2024 by Marijn Haverbeke |
| `crelt` | Copyright (C) 2020 by Marijn Haverbeke |
| `w3c-keyname` | Copyright (C) 2016 by Marijn Haverbeke and others |

### MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Everything else

Other than the files named above, no third-party source has been copied into this repository:
everything else the build depends on is pulled in as a package and is listed in `Cargo.lock` and
`pnpm-lock.yaml`, where each package names its own license.
