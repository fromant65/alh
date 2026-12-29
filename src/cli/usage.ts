export const USAGE = `usage: alh <command> [options]

commands:
  ledger start --run <id> --goal <text>
                          record run_started for a new run
  ledger finish --run <id> --outcome <done|failed|aborted>
                          record run_finished for an active run
  gate run --run <id> --command-id <id> [--task <id>] [--timeout-ms <ms>] [--allow-env <name[,name...]>] -- <argv...>
                          run and seal a gate in the current worktree
  gate verify --seal <path> --log <path>
                          re-derive sealed tree/test/env/cache/log hashes
  artifact put --file <path> --kind <kind> --producer <name> [--run <id>] [--task <id>] [--media-type <type>]
                          store an artifact in the artifact store
  artifact stat --ref <ref>
                          print artifact metadata
  artifact get --ref <ref> --out <path>
                          write artifact bytes to a file
  land --run <id> --task <id> --base <commit> --seal <path> --message <text>
       [--post-gate-command <cmd> --post-gate-command-id <id> [--post-gate-timeout-ms <ms>]]
                          land a verified seal into alh/integration
                          (--post-gate-command and --post-gate-command-id must be paired)
  publish --run <id> --to <branch> --commit <landedCommit>
          [--post-gate-command <cmd> --post-gate-command-id <id> [--post-gate-timeout-ms <ms>]]
                          publish a landed commit to a branch
                          (--post-gate-command and --post-gate-command-id must be paired)
  runs                    list runs in the store
  log --run <id>          print the raw event log
  status --run <id>       print a run summary
  config install-open-code [options]
                          install alh agents into the OpenCode config
                          (options: --config, --core, --dry-run, --no-backup;
                          default config: ~/.config/opencode/opencode.json)
  config tui [--core <dir>]
                          interactive TUI to inspect and edit config safely
  config roles [--core <dir>]
                          print parsed roles.yaml as JSON
  config models [--core <dir>]
                          print parsed models.yaml as JSON
  config resolved-models [--core <dir>]
                          print merged configured and lock-discovered models as JSON
  config refresh-models [--core <dir>] [--dry-run]
                          explicitly discover provider models and atomically update models.lock
                          (no implicit network/model access; --dry-run probes without writing)
  config providers [--core <dir>]
                          print parsed providers.yaml as JSON
  config profiles [--core <dir>]
                          print parsed profiles.yaml as JSON
  config validate [--core <dir>]
                          validate roles, models, providers, and profiles configuration
  config set-role <role-id> [--core <dir>] [--model <ref>] [--tier <level>] [--active <true|false>] [--dry-run] [--no-backup]
                          update a role field with diff preview and backup
  config set-model <model-id> [--core <dir>] [--compaction <value>] [--fallbacks <id,id,...>] [--clear-fallbacks] [--dry-run] [--no-backup]
                          update model compaction or fallbacks with diff preview and backup
  config set-provider-enabled <provider-id> [--core <dir>] --enabled <true|false> [--dry-run] [--no-backup]
                          enable or disable a provider with diff preview and backup
  config set-profile <deep|batch|multi-session> [--core <dir>] [--dry-run] [--no-backup]
                          select the active harness profile with diff preview and backup
  config set-profile-model <deep|batch|multi-session> <role-id> [--core <dir>] --model <ref> [--dry-run] [--no-backup]
                          update a role model_ref for a harness profile with diff preview and backup
  config backups list [--core <dir>] [--all]
                          list stored config backups as JSON (core targets by default)
  config backups restore <id> [--core <dir> | --config <path>] [--dry-run] [--no-backup]
                          restore a stored config backup (JSON config contents are suppressed)

options:
  --cwd <dir>             repository directory (default: cwd)
  --config <path>         OpenCode config path (default: ~/.config/opencode/opencode.json)
  --core <dir>            alh core directory (default: repo core)
  --dry-run               report changes without writing or backing up
  --no-backup             skip backing up an existing config
`;
