# Install, verify, upgrade and remove

Until the npm package exists, use the public source, not `npx vectorctc`:

```sh
git clone https://github.com/tjpoisal/vectorctc.git
cd vectorctc
npm ci
npm run check
node dist/index.js --version
```

Keep the built checkout at a stable absolute path. From a disposable Git project, invoke that absolute CLI path with `init --agent claude`, `init --agent cursor`, or `init --agent copilot`. Quote paths containing spaces. The source checkout must retain its dependencies and data directory. Do not use a private repository URL in public install instructions.

Back up client files before setup. Setup preserves other hooks, MCP entries and permission denies. Malformed JSON is rejected instead of overwritten; fix it before retrying. Switching from strict to hook mode does not remove existing denies: inspect them and remove only rules you deliberately no longer want. Re-running with a different CLI location can leave the old hook; inspect and remove that old exact command manually. Never replace another security hook.

Restart the host and approve its local stdio server. Verify tool discovery, a permitted write, a denied write with an identical file hash, and a corrected resubmission. Test native write, edit, patch, terminal and notebook paths separately. Claude hook configuration and Cursor's Write hook are not proof that all other paths are intercepted. Copilot's default agent is advisory; select the generated custom agent and inspect its tools. Human review and functional testing remain necessary.

For Copilot skills, copy a selected `skills/<name>` directory to `.github/skills/<name>/` in the authorized target repository. In VS Code, confirm skill discovery in the agent customization UI. This is a skill installation, not the unpublished VS Code extension. See https://code.visualstudio.com/docs/agent-customization/agent-skills.

To upgrade a source installation, retain the previous checkout/commit, build the reviewed new commit in a separate directory, rerun the acceptance fixture, then update the specific MCP and hook command paths. For rollback restore the previous commands and commit. Once npm is published, pin the exact version in MCP configurations and verify provenance before upgrading.

To remove: stop the MCP process, remove only the `code-traffic-control` server entry, its exact hook commands, and the CTC-marked instruction sections/custom agent. Preserve unrelated settings. Inspect git hooks before restoring a backed-up hook. `.ctc/` contains local findings and possibly source replays: archive or delete deliberately, rather than treating uninstall as permission to erase project history.

Network: optional semantic API and Unimatrix adapters require explicit opt-in. Local checks need no hosted subscription. Review replay retention and filesystem permissions before using sensitive code.

Linked targets: routed file paths containing a symlink (including dangling links and in-project aliases) are rejected. Edit the actual project file under its policy path instead. The local gate is not an operating-system sandbox against another process actively replacing filesystem entries during a request; use an isolated workspace when running hostile code.
