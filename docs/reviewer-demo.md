# Marketplace reviewer sign-in

The hosted OAuth consent page offers **Reviewer demo** when the requested scopes include `ci:read` and the service has a configured `DAGGLER_REVIEWER_PASSWORD_SHA256`. Provision a password drawn from 32 random bytes. Store its SHA-256 digest in unpadded base64url form in that environment variable. Put the password only in the secure reviewer credential field. The demo username is `daggler-reviewer`.

Start the Daggler connection from the marketplace draft, select **Reviewer demo** and enter the dedicated credentials. Each sign-in opens a separate one-hour session with a private in-memory draft database. A restart discards demo drafts. Reconnect to begin a fresh session.

1. Open Daggler. Browse repositories and select the synthetic `daggler-review-fixture/sample-pipeline`.
2. Open **Sample CI**, run 147, attempt 1. The single **test** job failed at **Check fixture**. Its step log reports exit status 1.
3. Open the run workflow and make a private draft. Change the step from `exit 1` to `exit 0`, then preview the diff against the fixture source.
4. For the boundary cases, an unrelated booking request requires no Daggler tool, a missing repository selection calls for clarification, and an explanation of the selected workflow leaves the draft revision alone.

The reviewer catalog reads fixed local responses. The hosted GitHub account flow, repository writes and event subscriptions are separate from this session.
