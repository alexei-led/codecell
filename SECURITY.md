# Security

This mod runs code that a model writes. Read [Permissions](docs/permissions.md) first: without a sandbox, permission rules do not see what plain code does.

These are vulnerabilities:

- `Code`, or a tool call in the code, runs where a rule, a hook, the dialog or the classifier should have stopped it.
- The interpreter runs without the sandbox while the `sandbox` setting is on.
- Something of a project runs before you allow the first `Code` call.

Plain code that does what your user account can do, without a sandbox, is how the tool works.

Only the latest release gets fixes. The marketplace installs from the `stable` branch. The zip of a release has an attestation: `gh attestation verify <zip> -R alexei-led/codecell`.

To report a vulnerability, use **Report a vulnerability** on the [Security tab](https://github.com/alexei-led/codecell/security/advisories/new). Do not open a public issue.
