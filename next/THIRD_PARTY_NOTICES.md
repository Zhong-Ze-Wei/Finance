# References and third-party components

## AIHOT news workflow reference

The optional news module was independently implemented after reviewing
[KKKKhazix/AIHOT](https://github.com/KKKKhazix/AIHOT) at commit
`cb5d4e533f85f07e9a417ac169d5225c5a69d2b8` (reviewed 2026-11-15).

Referenced material: `docs/selection.md`, `docs/grouping.md`,
`docs/architecture.md`, `packages/backend/src/editorial/analyze.ts`, and
`packages/backend/src/events/relate.ts`.

Borrowed design concepts include staged selection, independent optional scoring,
source provenance, explicit occurrence versus development relations, prompt
versions, saved AI results, and bounded background jobs. The implementation and
financial prompts in this application are newly written; the AIHOT runtime,
branding, datasets, and prompts are not bundled. AIHOT itself is not a runtime
dependency. Its upstream license is reproduced for clear attribution:

MIT License

Copyright (c) 2026 数字生命卡兹克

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

## Existing project reuse

The asset-identification prompt and multi-keyword news discovery approach come
from this repository's previous application. The new news module retains
keyword-specific Google News RSS discovery and reuses the existing `rss-parser`
package rather than implementing a new XML parser.

The optional server-side Tavily adapter also preserves the original
`searchTavilyContent` approach (title search with raw content), adding bounded
requests, source/title matching, provenance, successful-result caching and a daily
budget. It uses the [official Search API](https://docs.tavily.com/documentation/api-reference/endpoint/search).
`TAVILY_API_KEY` stays server-side; `TAVILY_DAILY_LIMIT` defaults to 20 attempted
requests per UTC day. No Tavily request is made when news is disabled or no key is
configured. Extracted material is attributed to the returned source URL and is
not presented as independently verified original reporting.

For a user-confirmed TUN/VPN Fake-IP DNS environment, the optional
`NEWS_FAKE_IP_HOSTS=cointelegraph.com,news.google.com` setting permits DNS answers
in `198.18.0.0/15` for the listed built-in feed hosts only. The default is empty.
HTTPS on port 443 is required, every redirect is rechecked, and all other
private/loopback/link-local addresses—including IPv4-mapped IPv6—remain blocked.
Custom feeds and literal IP URLs cannot use this exception.

Third-party package versions and their transitive dependencies are recorded in
the new application's lockfile. Their original licenses remain with the packages.

## Spreadsheet import

The browser loads read-excel-file on demand for XLSX files. The following components use the MIT License.

- read-excel-file — Copyright (c) 2018 gitlab.com/catamphetamine
- worker-f — Copyright (c) 2018 gitlab.com/catamphetamine
- fflate — Copyright (c) 2026 Arjun Barrett
- saxen — Copyright (c) 2012 Vopilovskii Konstantin   <flash.vkv@gmail.com> and Copyright (c) 2017-present Nico Rehwaldt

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

## Home screen icons

The build uses [@resvg/resvg-js](https://github.com/thx/resvg-js) under MPL-2.0 to render PNG icons from the project’s SVG. The renderer runs only in the build and development environments.

## Notifications

[web-push 4.0.0](https://github.com/web-push-libs/web-push) is an unmodified server dependency
licensed under [MPL-2.0](https://www.mozilla.org/MPL/2.0/). The npm package includes the server source.
[Apprise](https://github.com/caronc/apprise) and [Notify](https://github.com/nikoksr/notify)
were architecture references. Provider integrations use the documented HTTP interfaces.
See [notification channels](docs/adr/0025-notification-channels.md).
