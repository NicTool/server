# Changelog

The format is based on [Keep a Changelog](https://keepachangelog.com/).

### Unreleased

### [0.8.0] - 2026-12-27

#### Added

- delegation, history and group create/delete (#19)

#### Fixed

- write record validation errors as text (#20)
- send the client's address to a tcp or remote API (#21)
- pin a local MySQL's RSA key in api.json (#17)

#### Changed

- run the Playwright e2e suite (#18)

#### Other

- doc(changelog): link #22
- dep: api 3.1.0, dns-nameserver 0.12.1, dns-zone 1.4.1, validate 1.0.3
- configure: issue the remote API's certificate from the server's own CA (#16)
- proxy: verify the remote API's certificate, keep requests on its host, fix the docs (#14)
- web: edit permissions, and hide what the user can't do (#12)
- web: offer to create the first admin on a new install (#13)

- dep: api 3.1.0, dns-nameserver 0.12.1, dns-zone 1.4.1, validate 1.0.3 #22
- fix(web): a record's validation error shows as text, never as markup #20
- fix(proxy): the API sees each client's address, for its login limit #21
- feat(web): delegate zones and records to other groups, and change or revoke it #19
- feat(web): a History tab, and each zone's record history #19
- feat(web): create and delete groups #19
- fix(configure): pin a local MySQL's RSA key, so logins survive a restart #17
- feat(configure): a remote API's api.json carries a certificate it can use #16
- fix(proxy): verify a remote API's certificate; keep /api on the API's host #14
- fix(proxy): the API docs load, at /documentation and /api/documentation #14
- feat(web): a new install offers to create the first admin #13
- feat(web): edit the permissions of users and groups #12
- feat(web): edit a group's name and usable nameservers #12
- feat(web): hide actions the user lacks permission for #12

### [0.7.0] - 2026-12-20

- test(e2e): mock /nt/nameservers/status in the zone records spec
- Limit the configurator to admins, and fix the api.json download (#10)
- docker: run the server in compose (#8)
- Require a login for /nt/*, show nameserver status, ask for the current password (#9)
- fix(security): /nt/* needs an admin login once configured #9 #10
- feat(web): show nameserver status and failures #9
- feat(web): ask non-admins for the current password to change it #9
- fix(web): an admin saving their profile stays an admin #9
- fix(configure): the api.json download works, and comes before saving #10
- fix: a failed nameserver no longer stops the others #9
- deps: bump to latest #9

### [0.6.0] - 2026-07-30

- lots of nameserver plumbing

### [0.5.0] - 2026-07-27

- doc(README): updated installed instructions
- change: bin/nt_powerdns, use @dns-rr
- change: bin/nt_powerdns: moved to @nictool/dns-nameserver
- change: default file format is JSON (0 dep)
- change: NS config removed to API

### [0.2.2] - 2026-07-25

- test and start fixes

### [0.2.0] - 2026-07-24

- move group list to left nav
- replace dataTables/jQuery with Lit
- add bin/nt_powerdns.js
- style: prettier

### [0.2.0] - 2026-04-08

- webui progress
- can also load API in-process
- wiring up forms to object models
- improve configurator

[0.2.0]: https://github.com/NicTool/server/releases/tag/v0.2.0
[0.0.2]: https://github.com/NicTool/server/releases/tag/v0.0.2
[0.2.2]: https://github.com/NicTool/server/releases/tag/v0.2.2
[0.5.0]: https://github.com/NicTool/server/releases/tag/v0.5.0
[0.6.0]: https://github.com/NicTool/server/releases/tag/v0.6.0
[0.7.0]: https://github.com/NicTool/server/releases/tag/v0.7.0
[0.8.0]: https://github.com/NicTool/server/releases/tag/v0.8.0
