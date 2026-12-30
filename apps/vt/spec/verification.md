# What is proved, checked and tested

The laws in `spec/laws.md` are kept by proofs, models, tests and fences. This page says which claim
rests on which, what each assumes, and how to run it. ADR-0008 holds the decision.

| Way | What it covers | Where | Run |
| --- | --- | --- | --- |
| Lean proof | A rule of a model, for every size | `spec/lean/`, and the papers' proofs in [`cosys-work/cosys`](https://github.com/cosys-work/cosys/tree/main/proofs) | `npm run vt:lean` |
| Spock model | Every state of a small model of behaviour | `spec/spock/` | `npm run vt:spock` |
| Seeded test | vt's code, on the cases a seed draws | `test/`, named by `keeps('<law>', ...)` | `npm test` |
| Fence | A forbidden path the interface does not offer | `penGuard`, the signing API, the doors | `npm run typecheck`, `npm test` |

Only a test moves the ratchet. A proof or a model says the rule is sound; the test says vt's code
follows it. On 2026-12-30 a test keeps 54 of the 61 laws. A2, D3, E7, E8, G1, G3 and G4 are open, for
the reasons in `spec/laws.md`.

## Lean proofs in vt

`npm run vt:lean` compiles each model on the toolchain in `spec/lean/lean-toolchain`, with warnings as
errors, so an unfinished proof (`sorry`) fails. It then asks Lean what every declaration rests on and
refuses anything beyond `propext`, `Classical.choice` and `Quot.sound`.

| Law | Theorem | What it says |
| --- | --- | --- |
| T4 | `VoteTime.live_perm` | The live version of a vote is the same in any order of arrival, when version ids are distinct |
| T5 | `VoteTime.live_stable_after_seal`, `live_stable_of_distinct_ids` | After the window seal, later versions outside the sealed cut do not change the live version. When ids are distinct and the cut names only versions held at the seal, no later version is in the cut |
| T8 | `VoteTime.one_final` | There is at most one final version at a close. This follows from the live version being a function of the log and the close |
| E6 | `Quorum.quorum_monotone`, `sealed_of_same_signers` | More signatures never undo a quorum, and only the set of signers matters |
| E2, E5 | `payload_stable`, `sealed_mono_step` in `Seals.lean`, with their roll and result forms | Once a first signature fixes what a candidate seal is for, later steps do not change it, and signing it again does not unseal it |
| E3 | `ballots_stable`, `votes_subset` in `Seals.lean` | Casting does not widen the sealed set of ballots, and no vote is outside it |
| E3 | `Once.count_nodup` | A count over any list of blocks never holds a voter twice |
| E4, T6, H5 | `witnessed_unique`, `writer_alone` in `Seals.lean` | A witnessed time is unique when it exists, and stamps by undeclared authors alone witness none |
| F9 | `Tally.occurrences_eq_one` | An entry in a list without duplicates occurs in it exactly once |
| F2 | `Secrecy.body_perm` | Reordering a block's entries gives the same votes and the same voters, each as a multiset |
| T9 | `Secrecy.draft_never_leaves`, `leaves_is_final` | A version that is not final does not leave, and one that leaves is final |

T5 is false without distinct ids: a later copy of a version in the cut, with another stamp, can change
the live version. vt's ids are hashes of content, which is what makes them distinct.

## Lean proofs in the papers

vt relies on general results from *Collaboration Is Composition*
([doi:10.5281/zenodo.24026645](https://doi.org/10.5281/zenodo.24026645)) and *What Absence Costs*
([doi:10.5281/zenodo.24978085](https://doi.org/10.5281/zenodo.24978085)). Their proofs are public, in
[`cosys-work/cosys/proofs`](https://github.com/cosys-work/cosys/tree/main/proofs), and `npm run vt:lean`
does not run them.

| Law | Theorem | What it says |
| --- | --- | --- |
| C4 | `congruence`, `congruence_trace` in `CosysCalco/Mealy.lean` | Replacing each party's machine by a bisimilar one gives a bisimilar collaboration |
| G2 | `Bisimilar.trace_eq` in `CosysCalco/Mealy.lean` | Bisimilar machines answer every sequence of inputs alike |
| B3, F5 | `fold_order`, `recv_dup` in `CosysCalco/Order.lean` | A monotone machine reaches the same state from the same records in any order, and a repeat changes nothing |
| C6 | `order_finite`, `order_unbounded`, `order_chain` in `CosysCalco/Order.lean` | Under fair delivery, monotone machines reach the same logs, each under the finiteness or continuity conditions it states |
| D3 | `compositor_unit_left`, `compositor_unit_right`, `compositor_assoc` in `CosysCore/Org.lean` | Registries of pairings compose, with units and associativity |
| E7 | `sealed_positive` in `CosysSocial/Seal.lean` | A sealed fact only grows with the log, when the seal's authority rule asks for no more as the log grows |

These are theorems about the papers' machines. That a box of vt is one of those machines is what the
tests check.

Still to be proved (plan P.3): once per ballot as a linear resource, handler independence stated over
vt's own effect equations, and the conversion laws G1 and G4.

## Behaviour models in Spock

[Spock](https://github.com/leostera/spock) is a model checker with TLA+'s semantics.
`spec/spock/spock-version` pins the version. It visits every state of each model, so its answers are
exact for that model's size and say nothing about a larger one.

| Model | Size | Result | States |
| --- | --- | --- | --: |
| `two_machines` | 2 machines, 5 records | A log holds the parents of all it holds, and depends only on which records arrived (A4, C5) | 138 |
| `three_machines` | 3 machines, 5 records | The same | 1,480 |
| `vt_records` | 2 machines, 5 of vt's records | The same; vt's door is replayed against it | 296 |
| `fair_delivery` | 2 machines, 5 records | Every record written reaches every log, under weakly fair delivery (C6) | 264 |
| `log_refines_table` | 2 machines, 5 records | One numbered log is a refinement of the set table | 159 |
| `two_of_three` | 3 witnesses, 2 blocks | A voter counts once, a counted block is witnessed in time, and under a sealed list the count only grows (E3, E4, E7) | 29,272 |
| `one_list_each` | 3 officers and a reader, 2 lists | Peers agree on the sealed list and it stays sealed (E5, E6) | 2,457 |
| `signs_again_steps` | 3 officers and a reader, 2 lists | The steps vt's signing and sealing code is replayed against | 531,441 |

Six more models are meant to fail, and the check fails if one of them passes. Each shows that a
condition is needed:

| Model | What it shows |
| --- | --- |
| `no_wait` | Without waiting for parents, a log can hold a record whose parent is missing |
| `cuts_not_in_line` | Two machines can hold different sets with neither containing the other |
| `unfair_delivery` | Without fair delivery a record may never arrive |
| `open_count_moves` | Before a list is sealed, a later stamp can take a block out of the count |
| `signs_again` | If officers may sign a second list, two lists can reach a quorum |
| `one_list_can_stall` | If each officer signs one list, three officers with three lists reach no quorum |

`npm run vt:spock` also replays vt's code. It records 20 seeded runs each of the door, the count and
the result seal, and Spock checks that every step is one its model allows. Then it alters one run of
each kind and requires Spock to refuse it.

Twelve of the models were compared with TLC on 2026-12-30, with the same verdicts, and the same number
of states where a model holds. The comparison is not part of the check. Spock 0.21.0's export to TLA+
loses the next state in some step properties
([leostera/spock#112](https://github.com/leostera/spock/issues/112)), so those lines need reading by
hand before TLC's answer counts.

## What none of this covers

- The proofs and models are about the rules. Where no test ties the code to a rule, the code can
  differ from it.
- Signatures, hashes, encryption and the threshold key are taken as sound. Tests cover how vt uses
  them.
- The network is modelled only as delivery in some order. What someone watching it could learn is
  outside every model here.
- A model checked at a small size is evidence for larger ones, and a proof only where one is listed.
