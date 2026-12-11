# Release Radar release verification

| Check for 0.1.0 | Result |
| --- | --- |
| Install through a fresh Claude Code marketplace configuration | The client validated both manifests, discovered all three skills and ran the bundled engine. |
| Minimum supported Node.js version and development runtime | All 561 offline engine tests passed on Node.js 20.0.0 and 24.14.0. |
| Rebuild and dependency check | TypeScript passed, a clean build reproduced every shipped JavaScript file and npm audit reported zero known vulnerabilities. |
| Public files | A local comparison against private project and deployment identifiers found no matches. The new files also passed checks for personal absolute paths and credential-shaped literals. |

The outstanding field checks are a sanitized capture of the modeled adapter responses and a run against an operator-owned Azure DevOps sandbox. The release process also needs a check for future engine version changes. Each item has a completion condition in the [follow-up record](follow-ups.md).

| Check for 0.2.0 | Result |
| --- | --- |
| Release | Engine, plugin manifest and marketplace entry all read 0.2.0; published as commit `79a12e8` on `main`. |
| Offline tests | All 571 offline engine tests passed on Node.js 24.14.0, including the new `handoff-tasks.test.mjs`. |
| Rebuild | A clean TypeScript build reproduced every shipped JavaScript file. |
| Public files | The changed and new files contain no private identifiers or absolute local paths; every example name and host in the schema reference and the tests is synthetic. |

Open items from 0.2.0:

| Item | Why it matters | Next step |
| --- | --- | --- |
| `image.reference` keeps an App Service `DOCKER\|` prefix exactly as the source reports it, as it has since 0.1.0; the steps' `{source.reference}` strips it. | Cosmetic in the manifest and report, but consumers that read `image.reference` must strip the prefix themselves. | Decide whether the adapter should normalise the reference. That would change recorded manifests, so it needs a minor release with a note. |
| No warning when the promoted image is what every target of the handoff stage already runs. | In the first real use two components had nothing new to promote and the package was still complete, which can mislead. | Decide whether to add the warning; a small engine minor. |
