# Code signing policy

The application to SignPath Foundation has been submitted and is awaiting review. No certificate or endorsement is claimed. Unsigned development builds must be identified as unsigned.

The maintainer [@scenemax3d](https://github.com/scenemax3d) reviews changes, administers release access and is responsible for approving releases. Contributors submit pull requests. Require MFA for maintainers and signing accounts. Protect main, release tags and the signing environment. Require manual release approval and inspect the reviewed commit, dependency changes, build logs, test results and artifact contents before approving a signing request.

## Setup

1. Check [Foundation eligibility](https://signpath.org/terms), including distribution, project history, third-party licenses and review of downloaded binary dependencies. Add the required SignPath credit only after approval.
2. Connect the public repository to SignPath using its GitHub integration. Configure a trusted GitHub Actions build, a manual approval policy and an artifact configuration for a ZIP containing one Stagecue-Setup*.exe. Test both editions with a test policy first.
3. The GitHub signing environment accepts v-prefixed tags and requires approval from @scenemax3d. Put SIGNPATH_API_TOKEN in the protected signing environment as a secret with submitter rights only. Set SIGNPATH_ORGANIZATION_ID, SIGNPATH_PROJECT_SLUG and SIGNPATH_POLICY_SLUG as environment variables in GitHub Actions. Never give build jobs or pull requests the signing token.
4. Open [Windows installers](https://github.com/scenemax3d/stagecue-developer-studio/actions/workflows/windows.yml), choose **Run workflow** on main and leave **Submit to SignPath after approval** unchecked. Verify both installers on clean Windows machines. Create a protected v-prefixed tag at the reviewed commit and run the workflow on that tag with signing selected. Approve each request after checking its origin and contents.
5. Check the signer identity, timestamp and Authenticode trust on both returned installers. Record SHA-256 hashes. Distribution is a separate manual step. This workflow does not upload to a portal.

See the [privacy disclosure](README.md#speech-and-privacy) for network use and credential handling.
