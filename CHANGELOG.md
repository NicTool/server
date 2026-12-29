# Changelog

The format is based on [Keep a Changelog](https://keepachangelog.com/).

### Unreleased

- change(configure): an upgrade adopts only a NicTool 2.43 database #23
- fix(web): a NAPTR record's service takes text, not a number #24
- fix(web): a failed login says why #24 #34
- fix(web): clearing a record's TTL in the editor no longer throws #24
- fix(web): tables show an error when the API answers with an error status #24
- fix(web): the zone, nameserver and user tables wait for a group to load #24
- feat(web): move or delete several users at once #26
- fix(nameservers): edits made in the web UI reach nameservers on MySQL #27
- fix(web): the record editor's first Save click is no longer lost #27
- fix(server): refuse a request body over 1 MiB with 413 #27
- fix(server): the generated TLS key is readable only by its owner #27
- fix(nameservers): a nameserver added in the UI starts without a restart #29
- fix(axfr): secondaries running elsewhere may transfer their zones #29
- fix(axfr): saving the configurator again no longer leaves the old listener #29
- fix(nameservers): refuse DNSSEC on PowerDNS, which nothing here secures yet #29
- fix(web): a stale or unreachable session shows the login form #30
- fix(server): listen on every interface; NICTOOL_BIND_HOST narrows it #28
- fix(server): a fallback HTTPS port is kept across restarts #28
- fix(api): the tcp API stops with the server, even after kill -9 #28
- fix(api): stop restarting a tcp API that keeps failing to start #28
- fix(configure): refuse API port 0 #28
- fix(server): --help prints usage #28

### [0.8.0] - 2026-12-27

- feat(web): delegate zones and records to other groups; change or revoke #19
- feat(web): a History tab, and each zone's record history #19
- feat(web): create and delete groups #19
- feat(web): edit the permissions of users and groups #12
- feat(web): edit a group's name and usable nameservers #12
- feat(web): hide actions the user lacks permission for #12
- feat(web): a new install offers to create the first admin #13
- feat(configure): a remote API's api.json carries a certificate it can use #16
- fix(web): a record's validation error shows as text, never as markup #20
- fix(proxy): the API sees each client's address, for its login limit #21
- fix(proxy): verify a remote API's certificate; keep /api on its host #14
- fix(proxy): the API docs load, at /documentation and /api/documentation #14
- fix(configure): pin a local MySQL's RSA key, so logins survive a restart #17
- dep: api 3.1.0, dns-nameserver 0.12.1, dns-zone 1.4.1, validate 1.0.3 #22

### [0.7.0] - 2026-12-20

- feat(web): show nameserver status and failures #9
- feat(web): ask non-admins for the current password to change it #9
- feat(docker): run the server in compose #8
- fix(security): /nt/* needs an admin login once configured #9 #10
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
