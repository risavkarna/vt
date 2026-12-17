# The vt surface: verbs to keep bisimilar

Every verb upstream `vt` serves at `gotchoices/votetorrent` `feat/VoterConnectNetwork` `a8b3835`, read from
`packages/vote-cli/README.md` (MIT, VoteTorrent authors). CoSys `vt` serves each one with the same
name, arguments and observable result, except where a deviation in `deviations.md` says otherwise.
*Status* starts at `todo` for every row; the differential checker moves a row to `bisimilar` once
the same seeded script gives related results through both.

The statuses: `todo` (not served by vt), `built` (served, not yet compared), `bisimilar` (served
and compared with upstream's recorded answers on every pre-push run), `deviation` (served, and
compared as a row of `deviations.md` says). vt serves exactly the rows that are not `todo`, and
`test/ratchet.test.ts` checks that, that a `bisimilar` row has upstream answers to compare with,
and that no row goes back from `bisimilar`. The built-in `verbs` listing is not a row: every
daemon serves it, and the runner compares it from the first build.

## Tally

How far vt is, by track. *Implemented* is any status but `todo`: `bisimilar`, `deviation` or
`built`. `test/ratchet.test.ts` checks that this table counts the rows below, so a slice that
moves a row updates it too.

| Track | Verbs | Implemented | Bisimilar | Deviation | Built | Todo |
| --- | --- | --- | --- | --- | --- | --- |
| 1 network and officers | 51 | 51 | 49 | 2 | 0 | 0 |
| 2 elections | 12 | 12 | 12 | 0 | 0 | 0 |
| 3 registration | 48 | 48 | 48 | 0 | 0 | 0 |
| 4 keys | 11 | 11 | 11 | 0 | 0 | 0 |
| 5 vote | 4 | 4 | 4 | 0 | 0 | 0 |
| 6 results | 6 | 6 | 6 | 0 | 0 | 0 |
| All | 132 | 132 | 130 | 2 | 0 | 0 |

## Verbs

| Role | Verb | Upstream meaning | Track | Status |
| --- | --- | --- | --- | --- |
| officer | `found` | Found the network | 1 network and officers | bisimilar |
| officer | `join` | Join a second officer's network | 1 network and officers | bisimilar |
| officer | `mint` | Mint a voter join code | 1 network and officers | bisimilar |
| officer | `create-election` | Create the election | 2 elections | bisimilar |
| officer | `keyholder-policy` | Set the keyholder policy | 4 keys | bisimilar |
| officer | `invite-keyholder` | Invite keyholders to their seats | 4 keys | bisimilar |
| officer | `ballot-submit` | Propose and submit the ballot | 2 elections | bisimilar |
| officer | `task-sign` | Sign or reject a signature task: the ballot's (`--election --ballot`) or any kind by `--task <key>` | 1 network and officers | bisimilar |
| officer | `tasks` | List every approval waiting on the officer: signature tasks (registrations included) with their `--task` key, and with `--authority` the device-change requests | 1 network and officers | bisimilar |
| officer | `invite-officer` | Invite an officer (share written to a 0600 `--share-file`) | 1 network and officers | bisimilar |
| officer | `invite-authority` | Invite another authority (share written to a 0600 `--share-file`) | 1 network and officers | bisimilar |
| officer | `accept-invite` | Accept or `--decline` an officer or authority invitation from a share file | 1 network and officers | bisimilar |
| officer | `invites` | List the live officer invitations and the authority invitations | 1 network and officers | bisimilar |
| officer | `resend-invite` | Resend a live officer invitation | 1 network and officers | bisimilar |
| officer | `cancel-invite` | Withdraw a live officer invitation | 1 network and officers | bisimilar |
| officer | `admin` | Read the administration: officers, thresholds, pending change, accepted invitees | 1 network and officers | bisimilar |
| officer | `propose-admin` | Propose an administration change (add, edit or remove an officer, or thresholds) | 1 network and officers | bisimilar |
| officer | `cancel-admin-change` | Cancel the pending administration change | 1 network and officers | bisimilar |
| officer | `network` | Read the network: name, relay count, policies, proposed revision | 1 network and officers | bisimilar |
| officer | `propose-network-revision` | Propose a network revision (new relays only from a 0600 `--relays-file`) | 2 elections | bisimilar |
| officer | `cancel-network-revision` | Withdraw the proposed network revision | 2 elections | bisimilar |
| officer | `resend-network-revision` | Re-propose the proposed network revision | 2 elections | bisimilar |
| officer | `apply-network-revision` | Sign and apply the proposed network revision (single approver) | 2 elections | bisimilar |
| officer | `authorities` | List pinned authorities and search authorities by name | 1 network and officers | bisimilar |
| officer | `pin-authority` | Pin an authority | 1 network and officers | bisimilar |
| officer | `unpin-authority` | Unpin an authority | 1 network and officers | bisimilar |
| officer | `authority-peers` | List the authority's peers (last 8 chars), whether each is this peer, reachable or not, and the presence warning | 1 network and officers | bisimilar |
| officer | `add-authority-peer` | Add an authority peer from a 0600 `--peer-id-file` | 1 network and officers | bisimilar |
| officer | `remove-authority-peer` | Remove an authority peer | 1 network and officers | bisimilar |
| officer | `polling-devices` | List the in-person polling-device whitelist | 1 network and officers | bisimilar |
| officer | `add-polling-device` | Whitelist a polling device by its sha256 device hash | 1 network and officers | bisimilar |
| officer | `remove-polling-device` | Remove a whitelisted polling device | 1 network and officers | bisimilar |
| officer | `served-authorities` | List the authorities this officer can serve from this peer ('cap') and whether it does | 1 network and officers | bisimilar |
| officer | `serve-authority` | List this peer in an authority's peers (Settings > Serve) | 1 network and officers | bisimilar |
| officer | `unserve-authority` | Remove this peer from an authority's peers | 1 network and officers | bisimilar |
| officer | `elections` | Read current, proposed and past elections | 2 elections | bisimilar |
| officer | `revise-election` | Propose an election revision from a JSON `--revision-file` | 2 elections | bisimilar |
| officer | `withdraw-ballot` | Withdraw a ballot from confirmation | 2 elections | bisimilar |
| officer | `registration-policy` | Read the registration policy, its issues and the confirmation gate | 3 registration | bisimilar |
| officer | `set-registration-field` | Add or replace a registration field | 3 registration | bisimilar |
| officer | `remove-registration-field` | Remove a registration field | 3 registration | bisimilar |
| officer | `use-default-registration-fields` | Write the default questions as the election's own (refused when it has questions) | 3 registration | bisimilar |
| officer | `set-disclosure-policy` | Set a field's disclosure audience | 3 registration | bisimilar |
| officer | `remove-disclosure-policy` | Remove a field's disclosure policy | 3 registration | bisimilar |
| officer | `set-attestation-policy` | Set whether attestation is required | 3 registration | bisimilar |
| officer | `remove-attestation-policy` | Revert to the default attestation requirement | 3 registration | bisimilar |
| officer | `certifications` | Every authority's certification of an election, certified or waiting for co-signers | 6 results | bisimilar |
| officer | `certify-election` | Certify the published tally for the network's authority: `--outcome positive/negative`, optional `--statement` | 2 elections | bisimilar |
| officer | `registrants` | List the registrant roster | 3 registration | bisimilar |
| officer | `registrant` | Read one registrant and its lifecycle actions (sealed tiers to a 0600 `--out-file`) | 3 registration | bisimilar |
| officer | `access-history` | Read a registrant's access history | 1 network and officers | bisimilar |
| officer | `set-registrant-status` | Renew, reinstate, suspend or revoke a registrant | 3 registration | bisimilar |
| officer | `associations` | List a registrant's device associations | 3 registration | bisimilar |
| officer | `remove-association` | Remove a device association | 3 registration | bisimilar |
| officer | `attestation-challenges` | List attestation challenges | 3 registration | bisimilar |
| officer | `remove-attestation-challenge` | Remove an attestation challenge | 3 registration | bisimilar |
| officer | `reassociations` | List pending re-association requests | 3 registration | bisimilar |
| officer | `reassociation-review` | Review one re-association request | 3 registration | bisimilar |
| officer | `approve-reassociation` | Approve a re-association request | 3 registration | bisimilar |
| officer | `reject-reassociation` | Reject a re-association request | 3 registration | bisimilar |
| officer | `user` | Read this officer's user record and keys | 1 network and officers | bisimilar |
| officer | `add-key` | Add a key (`--recovery` for a vault-held recovery key) | 1 network and officers | bisimilar |
| officer | `revoke-key` | Revoke a key | 1 network and officers | bisimilar |
| officer | `revise-user` | Revise the user's name, signed over the engine digest | 2 elections | bisimilar |
| officer | `replace-signing-key` | Refused: a vt user id is the hash of its signing key (X11) | 1 network and officers | deviation |
| officer | `renew-intake-key` | Renew a stranded officer intake key | 3 registration | bisimilar |
| officer | `export-founding-bundle` | Export the founding bundle and its fingerprint to 0600 `--bundle-file` / `--fingerprint-file` | 1 network and officers | bisimilar |
| officer | `inspect-founding-bundle` | Inspect a founding bundle file | 1 network and officers | bisimilar |
| officer | `import-founding-bundle` | Import a founding bundle confirmed by a 0600 `--fingerprint-file` | 1 network and officers | bisimilar |
| officer | `paired-browsers` | List the dashboard browsers this peer paired | 1 network and officers | bisimilar |
| officer | `revoke-browser` | Revoke a paired browser | 1 network and officers | bisimilar |
| officer | `network-stats` | Read the network statistics | 1 network and officers | bisimilar |
| officer | `transparency-stats` | Read the registration transparency counts | 1 network and officers | bisimilar |
| officer | `owners` | List the cadre owner keys | 1 network and officers | bisimilar |
| officer | `sync-status` | Read the sync state: commits no other member holds yet (the sync chip) | 1 network and officers | bisimilar |
| officer | `owner-key` | Write this peer's owner public key to a 0600 `--key-file` | 1 network and officers | bisimilar |
| officer | `add-owner` | Add an owner key from a 0600 `--key-file` | 1 network and officers | bisimilar |
| officer | `remove-owner` | Works in vt; upstream at the pin refuses `remove-owner-failed` (X8) | 1 network and officers | deviation |
| officer | `bridge-config` | Read the REST registration bridge URL | 3 registration | bisimilar |
| officer | `set-bridge-url` | Save the REST registration bridge URL | 3 registration | bisimilar |
| officer | `bridge-sync` | Run one REST bridge sync pass | 3 registration | bisimilar |
| officer | `election` | Read one election: details, ballots and confirmation states | 2 elections | bisimilar |
| officer | `user-history` | Read this officer's user event history | 1 network and officers | bisimilar |
| officer | `disclosure-preview` | Preview a registrant's disclosure to an audience (values to a 0600 `--out-file`) | 3 registration | bisimilar |
| officer | `association-requests` | List the authority's association requests | 3 registration | bisimilar |
| officer | `enable-intake` | Enable encrypted registration intake | 3 registration | bisimilar |
| officer | `approve` | Approve a registration | 3 registration | bisimilar |
| officer | `refuse` | Refuse a registration (negative control) | 3 registration | bisimilar |
| officer | `peer-sync` | Sync peer registrations | 3 registration | bisimilar |
| officer | `release-window` | Open the release window | 6 results | bisimilar |
| officer | `tally` | Tally the votes | 6 results | bisimilar |
| officer | `publish` | Publish the tally | 6 results | bisimilar |
| officer | `results` | Read the election results | 6 results | bisimilar |
| officer | `dashboard-code` | Mint a dashboard pairing code | 1 network and officers | bisimilar |
| officer | `capability` | Read the shared voter-invite capability | 1 network and officers | bisimilar |
| officer | `owner-setup` | Set up the network owner | 1 network and officers | bisimilar |
| officer | `authority-id` | Read the authority id | 1 network and officers | bisimilar |
| officer | `registrations` | Read the registration queue | 3 registration | bisimilar |
| officer | `readback` | Read peer readiness and memory use | 1 network and officers | bisimilar |
| officer | `stop` | Stop this peer daemon | 1 network and officers | bisimilar |
| keyholder | `join` | Join the officer's network | 4 keys | bisimilar |
| keyholder | `accept` | Accept the seat invitation | 4 keys | bisimilar |
| keyholder | `dkg` | Drive the distributed key generation | 4 keys | bisimilar |
| keyholder | `release` | Release the key share | 4 keys | bisimilar |
| keyholder | `decline` | Decline the seat invitation from its share file | 4 keys | bisimilar |
| keyholder | `dkg-status` | Read the DKG phase, this seat's state and overdue keyholders | 4 keys | bisimilar |
| keyholder | `results` | Read results for peer agreement | 6 results | bisimilar |
| keyholder | `capability` | Read the shared voter-invite capability | 4 keys | bisimilar |
| keyholder | `readback` | Read peer readiness and memory use | 4 keys | bisimilar |
| keyholder | `stop` | Stop this peer daemon | 4 keys | bisimilar |
| voter | `join` | Join with the code; `--audit true` asks for every shared record (X12) | 3 registration | bisimilar |
| voter | `register` | Register the device | 3 registration | bisimilar |
| voter | `stage-association` | Stage the association request | 3 registration | bisimilar |
| voter | `answer-challenge` | Answer the registration challenge | 3 registration | bisimilar |
| voter | `read-decision` | Read the registration decision | 3 registration | bisimilar |
| voter | `cast` | Build and sign the vote | 5 vote | bisimilar |
| voter | `send` | Pool and send the vote | 5 vote | bisimilar |
| voter | `results` | Read the election results | 5 vote | bisimilar |
| voter | `registration-code` | Write the registration code to a 0600 `--code-file` (registered device) | 3 registration | bisimilar |
| voter | `reassociate` | Re-associate a new device with a code or identity file | 3 registration | bisimilar |
| voter | `reassociate-advance` | Advance a pending re-association | 3 registration | bisimilar |
| voter | `reassociation-status` | Read the re-association resume state | 3 registration | bisimilar |
| voter | `device-retired` | Read whether this device was retired | 3 registration | bisimilar |
| voter | `receipt` | Reveal the saved vote receipt into a 0600 `--out-file` | 5 vote | bisimilar |
| voter | `eligibility` | Read whether this voter may vote now | 3 registration | bisimilar |
| voter | `registration-fields` | Read the registration form an election asks for (its field policy) | 3 registration | bisimilar |
| voter | `election` | Read the election card (title, state, key counts) | 3 registration | bisimilar |
| voter | `timeline` | Read the derived election timeline | 3 registration | bisimilar |
| voter | `keyholders` | Read the election's keyholders and released key count | 3 registration | bisimilar |
| voter | `forget-networks` | Clear this peer's recent-networks list | 3 registration | bisimilar |
| voter | `readback` | Read peer readiness and memory use | 3 registration | bisimilar |
| voter | `stop` | Stop this peer daemon | 3 registration | bisimilar |
