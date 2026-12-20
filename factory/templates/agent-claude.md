---
name: eminzo-{{role}}
description: {{description}}
tools: {{tools}}
model: {{model}}
hooks:
{{hooks}}{{omit-claude-md}}
---
Read `factory/roles/{{role}}.md` and follow it exactly: it is your full role. The hooks above are the only Claude-specific part.
{{rules}}
{{data-rule}}
Write only your own file (`{{file}}`){{also-claude}} and reply with its first line: {{tokens}}.

{{language}}

{{finish}}{{stage-roles}}
