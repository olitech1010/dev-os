# Releasing Dev-OS

A pushed tag publishes to npm through `.github/workflows/release.yml`. Nobody runs `npm publish` by hand, so npm and `main` stay in step.

## Once, on npmjs.com and GitHub

1. On npmjs.com, open the `@olives/devos` package, then **Settings**, then **Trusted Publisher**, and choose **GitHub Actions**.
2. Enter organization or user `olitech1010`, repository `dev-os`, workflow filename `release.yml` and environment `npm`.
3. On GitHub, open **Settings**, then **Environments**, and create `npm`. Add yourself as a required reviewer if you want to approve each release there.

No npm token is needed. npm accepts the workflow's own identity.

## Every release

1. Change the version in `package.json`, `VERSION`, `CLAUDE.md`, the README badge and `.claude-plugin/marketplace.json`.
2. In `CHANGELOG.md`, rename `[Unreleased]` to the version and date.
3. Check that they agree, and run the tests:
   ```bash
   npm test
   ```
4. Render the demos again if the command output changed: `devos record docs/demos/setup.tape`.
5. Merge to `main` and wait for CI.
6. Tag the merge commit and push the tag:
   ```bash
   git tag v5.4.0
   ```
   ```bash
   git push origin v5.4.0
   ```
7. The workflow checks the tag against every version, runs the tests, publishes, and runs the published package once.

Check the result with `npm view @olives/devos version`.

## If it fails

- **The tag does not match:** delete the tag, fix the version on `main`, and tag again.
- **npm answers 403 or 404 on publish:** the trusted publisher settings do not match the values above.
- **A bad version was published:** publish a fixed patch version. npm does not allow a version number to be used twice.
