# ZombieCoder Integrity Manifest

> **কী:** repo-র source, scripts, tests, skills, `package.json` ও `LICENSE`-এর
> SHA-256 manifest। **কেন:** accidental বা unauthorized change ধরা। **সীমা:**
> এটা legal identity signature নয় — যে repo edit করতে পারে, সে manifest-ও
> regenerate করতে পারে।

```text
╔══════════════════════════════════════════════════════════════════════════╗
║  root  43bb29e46bafb88578d9310e5020378d2483cf4deb8c48bdfff027f57345a4f4  ║
║  files 216 · bytes 2050642 · base 88e0a70 · dirty                        ║
╚══════════════════════════════════════════════════════════════════════════╝
```

| Field | Value |
|---|---|
| Schema | `zombiecoder-integrity/v1` |
| Generated (UTC) | `2026-12-04T01:27:23.713Z` |
| Base commit | `88e0a70` |
| Branch | `main` |
| Code tree | `dirty` |
| Files | 216 |
| Bytes | 2050642 |
| Root SHA-256 | `43bb29e46bafb88578d9310e5020378d2483cf4deb8c48bdfff027f57345a4f4` |

## Scope

- `src`
- `bin`
- `scripts`
- `test`
- `mcp`
- `docs/skills`
- `install.sh`
- `package.json`
- `LICENSE`

## Verify

```bash
npm run integrity:check
```

`--check` কোনো file লেখে না; mismatch হলে exit code `1` দেয়।

## Files

| Path | Bytes | SHA-256 |
|---|---:|---|
| `bin/install.mjs` | 97226 | `275b9bec904c9356be2e48b235364dedfc5eeacf3fd8e43d5d07ba86d14f3e31` |
| `bin/quick-install.mjs` | 5641 | `c6847f6d2dae8c70dfb2f03d665784e2f382884585a1f6e140b232dc8432bfcc` |
| `bin/update-install-lib.d.mts` | 1065 | `009ed29ac700751f64ccfefb3c33e3a5eee2fd3c7a2a101c4d8b63d0f43ba4d4` |
| `bin/update-install-lib.mjs` | 11578 | `9d83e8d27c7ad84d20bf2c367a182096081a4533ebb15f6db152e8d2be4181e4` |
| `bin/update-install.mjs` | 32316 | `162aaf73c97447c4dca505bd5418fcc420a66750244de80838a3599c28cc4aa5` |
| `docs/skills/bootstrap.md` | 574 | `0580d9dff2bf4a466597b5dcb41792ba7bba22175e37ff95dfa716acb057e51c` |
| `docs/skills/cpanel.md` | 1867 | `f056fa581f9a0fa268556d8769fc2c5389a864fbd552e90b1692efde0c003537` |
| `docs/skills/evidence-before-confidence.md` | 3140 | `6f05dd0fc50a97fb8d0eaf77be0f68aee5ee4760847e98a7d3ca3ffb51fe21f7` |
| `docs/skills/fastapi.md` | 1655 | `336760d1a90ba33630224332e9da615b214d3ec627095be9ced772a4fbfb3d34` |
| `docs/skills/first-principles.md` | 1752 | `a6081c550298eb25bbb9d887be98e642a7a4f239ece4b9c8b3cec9865297db3a` |
| `docs/skills/laravel-market.md` | 4175 | `4fa4ae4e951967bfa750d417dc67e16b41c478b48035a1e34d62b065d8475fac` |
| `docs/skills/laravel.md` | 1910 | `51b883d978bb3413e243cee90e00db1e25a6b200fd0eaf38d4576aedbb079dec` |
| `docs/skills/llama-cpu.md` | 576 | `349dbaa66d650c820595498287f3799ac9efb39b11b7391f8680103e84380aef` |
| `docs/skills/next.md` | 1669 | `afdf6e2a125f8f9db4357c2d11375dd76f2d3b6d75fe3cf21550c105d6b6d254` |
| `docs/skills/node.md` | 1392 | `44a57ebd465774ec2dba3a736e27c24b4e0dd8370ee5a3ada1a642d5a3301f27` |
| `docs/skills/ollama.md` | 512 | `81dfb0ff1ba9b7596304e63c3e8b6ccbde844ea8ca6bfd7f79012795b4053813` |
| `docs/skills/python-regex.md` | 3759 | `c3afda66297c80485974f66c4212eec935bfccd4431c75c6c6f2210e1406aa95` |
| `docs/skills/python.md` | 1435 | `1fbd7bf69b3ee47b25c0ce08222989be4f2c74ce008f3702b7f913e584cf3b86` |
| `docs/skills/resource-optimization.md` | 1624 | `4180017cb251d46c33afae2b19b44d83ce7f52f6b315b3d0d5e0bd2bb182500e` |
| `docs/skills/root-cause.md` | 2233 | `e7d7c17627003302afa2e8ad48416d93cb4181572f451703b44dae518e34f811` |
| `docs/skills/scrape-verify.md` | 3098 | `2234c0e92c4ee379cf1268d6f2f62fbf12a1443f73f30f0d36a9f1b41671ef8d` |
| `docs/skills/server.md` | 1685 | `0149a648a6e8b4d8104097986e6796ceb224433707f5e73c281de5e7577eb4e3` |
| `docs/skills/tailwind.md` | 595 | `d89971988125a3d5cc457034e172ca54d758d03c277e9a8b57554b7d06e38e1b` |
| `docs/skills/test-planning.md` | 2494 | `0f5f716de429fdfb778a3e8ce8a170a2201bdbd1fbb4b8d2b2e803d2936f24cf` |
| `docs/skills/threat-model.md` | 2375 | `8797750b7ae0dcece533a490321a848485f858f6f34d2028006b2b5ca0ce6ed1` |
| `docs/skills/typescript.md` | 638 | `07d314e2ab542bbfe39b5fdcfd1e4f8ebc255b61ca989c3f9970608e1095cc5e` |
| `docs/skills/uiux-delivery.md` | 3952 | `c2a66f4f4f3edbee5135b6e4b05ef82165f35baf1f9a7138c0d0f0d268394e15` |
| `docs/skills/web-delivery.md` | 4247 | `61ce13fc7897d4cb1a7bd59cfaa058ef6d94d6d7e7cb34295b179bc7e72cf0db` |
| `install.sh` | 38131 | `9bb2f12498a4f9114cf3eefa999894f10ac7e9e112ad518ed0f9d585ad02d80b` |
| `LICENSE` | 1961 | `d06b8b22307bf25fa4e3dba778ad2ccc1350c2e5cd1b5e6ed40c2de25b6cd95a` |
| `mcp/cdp/e2e-live.mjs` | 6342 | `5bba9df285ffec88c07da877df772b4c7f08aeedee21adf7845e1b7d4b961a53` |
| `mcp/cdp/README.md` | 4509 | `9be4ea29ff1173489eeebf66746ce5113070b11f6c17050c6ac4bd85c9e3e559` |
| `mcp/cdp/selfcheck.mjs` | 2568 | `1379edf5498878c5d38aa39ab2d49593a3f1a8a265c3bb35e68826e9ab208c21` |
| `mcp/cdp/server.mjs` | 44133 | `1cd7d6b76b37432b349ec08f5c7b9ad409292c36a8b459b9c008f3201168b6e6` |
| `mcp/cdp/test/cdp.test.mjs` | 5175 | `939966e51585d6ed91f3ef0b97e97e93d530a20c1a1ae9027d38efc775078a26` |
| `mcp/image-brand/e2e-live.mjs` | 2781 | `8ae7c8c7ce022cbb80f049d56aeec5719dfc69cc90ee87c3aed8006454ebc04f` |
| `mcp/image-brand/fixtures.py` | 1731 | `bee4ffeed922dafa6a11c47dfca4ff1c9e647dbf12038cc8cff3d6d31ff1ea44` |
| `mcp/image-brand/mcp-client.mjs` | 296 | `131a4fcb5d60dff790af5ba3aaedd9d919cea7ea96140e73c4d616947925fbd6` |
| `mcp/image-brand/pipeline.py` | 26973 | `8c358d461af230b12a6a05af3696fb320e08d1ad6f6d4101e9dd231f2f433d0c` |
| `mcp/image-brand/README.md` | 9487 | `ff977c0a815c52d7529a18d05422d4c26eeb941aeeca1416181049feb2da3ba5` |
| `mcp/image-brand/selfcheck.mjs` | 3386 | `d57ffb1a1205eaa301eb9d067b10093e51aa3a7f96c61987a16dab12f1a0ae3c` |
| `mcp/image-brand/server.mjs` | 46302 | `732d101c9df2739b3b81e30cb799ac371b4fc93d1ea89421b2fad0157dd60847` |
| `mcp/image-brand/test/image-brand.test.mjs` | 6621 | `c4613c3755ccbdfdd1f34306947fe55bf0b1f14f184c7c0b018772308714176e` |
| `mcp/public-api/README.md` | 4109 | `750438f9e795c5d1676a71eb7495e3e3146180258766445eca8f5f2f51ab1bae` |
| `mcp/public-api/selfcheck.mjs` | 2649 | `cd5083dbd0126e4f641c54f1d715c3ac6c48f6434a87ee5516cc9e3ed226f58f` |
| `mcp/public-api/server.mjs` | 3188 | `709ded85e81ecfb16c9df0650735e22a7bc9327383be133720e72c0e3bd54e3e` |
| `mcp/public-api/sources.mjs` | 17211 | `bd18b936496f7cc34e390f2d3f8b5ac54a8cf412e7d447e40b42b26868ad55fc` |
| `mcp/public-api/test/public-api.test.mjs` | 3599 | `eb0ffc399dfab82869c693130792b2da6c911e27126cffc8f4fbd5619c26ebd1` |
| `mcp/shared/client.mjs` | 2609 | `acc65207ae92b58082f2ff1df8570d076c710b5303a6ea7fe51f6ac1a62c088c` |
| `package.json` | 3450 | `8760736699da4ae0ddc4bd913b24ec9dcfd685d7fabc9bfdecc9138cd4ed6cfe` |
| `scripts/agent-model-sync-probe.mjs` | 8715 | `9c4035817fe57f01543fb348a334a6e161f31a9acecdfed4d8ab366e5c738607` |
| `scripts/agents-check.mjs` | 7072 | `5b69f4f62f2b467db3312f8fa74f64341e00de753d899abf7229282922f1bbbf` |
| `scripts/allow-always-check.mjs` | 3138 | `514642a97a4f3a3a3f67b68789d8b2e1665680d2623e79d14ba640c6d395c257` |
| `scripts/audit-install.mjs` | 9325 | `74ab674aa38fac5104a0ba89de7127f33ca12817d225602fe3df363ec61fa5d5` |
| `scripts/check-claim-gate.mjs` | 6516 | `17a5e142e5270c99bc11683944012a2e1b77ce67a48d7b1db91b955256ca8343` |
| `scripts/check-clone-install.mjs` | 8713 | `cd98c915d0e262299fd8fd903a9c8a16539b4184fe93ac8306a1f9569c453184` |
| `scripts/check-install-assets.mjs` | 6538 | `2ebbd9ec3122f9ca50ef1501bb8c878b686ed970445ef02f46aadff2d0f445f0` |
| `scripts/check-install-surface.mjs` | 10975 | `f30d503655ef2af77f6c099cb1f8e5a3975f4905a38531a70f9c487ff5b7a3fb` |
| `scripts/check-journey-ui.mjs` | 9897 | `f26d170125dec159aef5253700ab31cc183f541e3faeb233e031c2217574ba31` |
| `scripts/check-release.mjs` | 6497 | `9ec29c06bbe9009b62d2452977c091fc407eb091684f06cb11d02e1417f642fc` |
| `scripts/check-skill-library-yaml.mjs` | 10759 | `9f381d6eb1909629eff70d925239291b34391731b35d853ecf4c3426766ac357` |
| `scripts/check-ui-surface.mjs` | 8653 | `a36064a580d3db676c0658e2a8a71341a2ef38d1d36375886f9061296c5499b6` |
| `scripts/check-word-control.mjs` | 4344 | `6dab7bff7f4d54a4471571ad4b1f1d30bf9ec71e01ca1455aca54cf1f9275a67` |
| `scripts/configure.mjs` | 14554 | `2942e8901fb43ebf75149ec29a2cf8429889f02a6e6e8d05e264e6e3ee5c87fe` |
| `scripts/docs-check.mjs` | 779 | `391e4b5f418b6357a67bba6019b2c2818fb3e86889a4eaba0722dc49802917e7` |
| `scripts/e2e-install.mjs` | 15665 | `cc05fde52960d02665f7b6db50be11a55e672d567e3f8aeaf8e900d246748629` |
| `scripts/e2e-modules.mjs` | 11543 | `1694ac11608f0d270a9d4f9b4495477a6faca49a75394f9ea5d639845eeba8a8` |
| `scripts/finalize-probe.mjs` | 4698 | `ed5db5c8fcad94430a996a2897087e78bd03c19613784fc61e8480e656d8f9a8` |
| `scripts/five-steps-probe.mjs` | 7003 | `f212a94be2e512963b5a5721797880c006089327efe6f8c02b7d26b5d70362da` |
| `scripts/identity.mjs` | 4840 | `6cd9ec01f95af6a376745b4db047abd8ae77e5867fd5d6a91a99c82f1033f32d` |
| `scripts/integrity.mjs` | 10412 | `a3a5b5088aa601a1753b1032e21d390ada5b9b32ed4a54de8900357c488a9515` |
| `scripts/lsp-diagnostics.mjs` | 8920 | `9ee3431929bf4fec4e39d822e0a1876380229fda3408b7fa8c2f326a51ab4121` |
| `scripts/lsp-probe.mjs` | 7294 | `77f7d44d6529d2d73376c4ca09053c046d3209af0b90ec1da5fda2335c4fe7ae` |
| `scripts/merge-probe.mjs` | 4829 | `434ee159ce6937301fe3f22918b238c8e991c570c26a6e6157b5736c73d9a1dd` |
| `scripts/modes-check.mjs` | 4348 | `a43227189fbdeea4c38794504fb5a2433319160fd1c1e01ab9fe0e6a4dd7400b` |
| `scripts/setup.mjs` | 13155 | `e94736e71aaebd3560c5d9636dc6a994a611f023edbcc779e3bf5c28b742a24a` |
| `scripts/symbol-probe.mjs` | 3452 | `f9377dbe1d9f199a6d0a139ee46dc2ef4708fadc2dc1441ae5475c550dddc8fe` |
| `scripts/verify-agent-route.mjs` | 8008 | `64647a5b434d85fc8d0bc5d31dd610a2a3df0f5a75624aead0265b27dd5f5a84` |
| `scripts/verify-wiring.mjs` | 32415 | `f991c7dcdfa302a8e2fb01779d51599c948c0a5404f1f47d196d883a1abbdadf` |
| `src/agents.ts` | 13512 | `c7be2a54baa11ec651d63c24ad7295914c42281fb001ea6ba30d13092500e436` |
| `src/agents/base.ts` | 8987 | `0a9b0b480cdfc8e796631b109e2c69c62e6bc4714e1004ed796bef6c76a2ecfb` |
| `src/agents/brishti.ts` | 1905 | `1a894e846c733aac9c61b3c22b7d5f3254dc3063bdd0b604b2e697763f087de5` |
| `src/agents/build.ts` | 2203 | `723593ddf6be8cb2f3c13381f639ef008110c9d205d784ecbbadc5ca22b261e9` |
| `src/agents/defaults.ts` | 7619 | `9ba34f312390825d950385743a813434bf6935ced71eb239ab80c34a94c64772` |
| `src/agents/domainRouting.ts` | 4216 | `6da1fa01acdfbbb4bf0faffa8bd6d1bcebb12b900d5a762d95a90e2c13aeb652` |
| `src/agents/domainSkills.ts` | 3091 | `6e93584dc5f80b568e719a2648b7b520d132f875541625c3fe360d98cdecfefb` |
| `src/agents/halim.ts` | 1935 | `2ddc0f5097e4d703b0e64548f4e6e1f930ec2e0dcfa6b5743ab117421e5ec83f` |
| `src/agents/index.ts` | 4600 | `0c328adf78fb0ac445a1fe7d0ca3804dbe07479001f51548aff177a6d2bed246` |
| `src/agents/intentJudge.ts` | 159 | `26112334f7758b1c189c255dc76b68850666ffc3e5ec52a0a9354306a1debdd6` |
| `src/agents/jarin.ts` | 1650 | `ff791ee47845d672a9dc86754d6f046a57e6b919395246015b8ed97241a6f603` |
| `src/agents/majnu.ts` | 1820 | `d3f0aa732c87dadd00cac7866b19e4a08440e5d56e86066e5d0ee79334f3e61a` |
| `src/agents/manu.ts` | 1781 | `04d229ac7298a076a5db7673d8bf0a76cfe5d6cf8931ef9f64f5570a03c8aeca` |
| `src/agents/nila.ts` | 2034 | `a93a830cfe43253033106aecab81a3106b0c84daf2c0e2b1d7c959c6450a717b` |
| `src/agents/plan.ts` | 2263 | `4850b25f6b6d9da7ff55e8151dbf35b6382e9eb560e047a4c77ff76bb5834eae` |
| `src/agents/rashed.ts` | 1748 | `75fe74123f35f4f3e447ffab619d19b20aa6be3dce4e6931db9645ec3f6e83b3` |
| `src/agents/route.ts` | 15303 | `81f08126dba9c30c18eb50eda7c79e07a66a3f9510c77da0d895437558a2b0d6` |
| `src/agents/runtime.ts` | 11197 | `979d1463025a3a4d5de03a282bc217c7f29a3ce1337d4dba17c403521519a7a4` |
| `src/agents/shared.ts` | 8372 | `78b4824adffae1e610df662f16a77ca229f93ca7e93b797447566af45092fbdc` |
| `src/agents/tuhin.ts` | 1964 | `9ff9a03166f09d8909ae2da277e30d62fd0f81e1f6deb68f8f103d811a031f14` |
| `src/agents/turn.ts` | 4186 | `155a2aa1320138244baacc91f46474f225d06847de9f84a7fe0cb2e30e090ac7` |
| `src/agents/types.ts` | 4040 | `7220e8a304ec1e85b2702709cd872b249804fa264ea22155a748859990bbec0d` |
| `src/agents/zombiecoder.ts` | 2380 | `da0185cb6f028e3c2b112c44c0029597f269dcf31300ab48cb384b48213975ea` |
| `src/ethics.ts` | 12749 | `ff044cef999a1cc0c8eb0deb06d6bfaffd06de5504bc1f3837753db38a78db67` |
| `src/generate.ts` | 6365 | `cd055ec2c0b40e753499298ef2434a4e1e9e6e470385b368a761a3abdbb6da90` |
| `src/identity.ts` | 11767 | `e0a07f913823045857b811ed7cf87e9bc34172cd0fb0662ce75a92691cc49ffd` |
| `src/install/space.ts` | 3813 | `098fe34dfe34003f1ad66cb1e6aa32f4ef8415bc9d81f198c61776fbd31f4931` |
| `src/plugin.ts` | 126148 | `b722f288f05e34d5061670c2dcf8cc984de2fd365214f94546bb6beef3fb997e` |
| `src/roster.ts` | 11139 | `2bb3a661be7088283cc30a6b245460653b48011893fd390861df5536b2b3ed87` |
| `src/runtime.ts` | 16246 | `948b7c19df008d0961526d10d3f56c3c5a4739b9756e9487aa2fa0768fa41314` |
| `src/zombie/circuitBreaker.ts` | 8526 | `a786855b8c6146dacc4d366976516883456d1c2644094cc773c70c4c63a0dba7` |
| `src/zombie/claimEvidence.ts` | 4478 | `cc89b48bcb48fa6a01c424beea54ad6ddd215d9e2fdf9df3c7d83cf1d1494379` |
| `src/zombie/context.ts` | 25626 | `ac875d0b8c9593c85726a73c84ad263cc09d8fd9cc960f1e26d5dfbbe37d997a` |
| `src/zombie/defaults.ts` | 3737 | `8343aa089d2fd9b8d4995f600f413dd5e4f650e4351c966583ae26e3552b7ec6` |
| `src/zombie/design.ts` | 13478 | `7374301b4ebc6d5754456c7396cc85ee7cda6c599aa8c2d8a3c4e4cc7a83d3d0` |
| `src/zombie/docsConsistency.ts` | 4401 | `c691b4f92f04e6f37606c0ef18823461bcd8fc6f489aeb52047bc4476a60fd27` |
| `src/zombie/focus.ts` | 17625 | `beb07ef9053a34c5b57106ed292a27c3fe4085b0e835aee110f0746e3c6a88dc` |
| `src/zombie/frontmatter.ts` | 10771 | `97a5c91c10c8edf838b7e6d47ad2549874885c0316254c3457434ceff0f07b16` |
| `src/zombie/goalContract.ts` | 17188 | `203c712b37125b4e8cc331bfd644c2cdce9db4990551b53ff6388e0a1b9fb997` |
| `src/zombie/intent.ts` | 1358 | `a84a333928237442d0b6b7e558cf59bfb953f8d3d1e2f0247ce58a876f50da2e` |
| `src/zombie/intentChecklist.ts` | 10972 | `02bb5c1d757b1b26c8ec49c81ad40c1e819d1fc1ea4fbb5f06acdc1a53de25d7` |
| `src/zombie/intentChecklistRuntime.ts` | 3908 | `3a3056955fa6444a8a28354fc0a084779054dba6895002c239d4e0f9105bb61a` |
| `src/zombie/intentJudge.ts` | 646 | `bfb23423093427aea3b84c0e8da05f1621d0545c37e6cbf5c210fe4de2d12352` |
| `src/zombie/intentRules.ts` | 4036 | `6144630ac022fb9293e17ba022a5530ea44340f021697fd929042085b9f83d5e` |
| `src/zombie/investigation.ts` | 8389 | `3c623a27de50d78ec47fbeba309c3cd21387e344c68b0fed63a5bf6eb52353e4` |
| `src/zombie/investigationPackage.ts` | 5179 | `4453bdb4e1388c4d743670dd9d5765c9b3a896eff8f3e4eb86987a4b998a7eab` |
| `src/zombie/io.ts` | 5501 | `ea1e2e86293380c1af37d143ed53fa231d824022a42d95c0c8aebf5542c255fd` |
| `src/zombie/journey.ts` | 10352 | `33575086bbf5c868d1575b9630782bc70ed56b23422eea37d1a3f5ead3c6da2b` |
| `src/zombie/lsp.ts` | 13112 | `4ad4e476d20812de3f93bb8182d535cd3e1ed2764a8e117083daa9511cb25604` |
| `src/zombie/lspConfig.ts` | 7794 | `afcb29b0335f0d693780057eedb9db4f37310b4dddde1b083d5b972f0bf7f66b` |
| `src/zombie/mcp.ts` | 5564 | `2222d1adb6307c9767ac7392457acd25cf991c9130559825cc5ab383d6503b8a` |
| `src/zombie/mcpConfig.ts` | 3171 | `75b82836105f6d2fe16a42d90c2de5c72efd7043b5e5f127243f6769e15baaf8` |
| `src/zombie/memory.ts` | 13665 | `6b2a6a52ad2965b37bfcc605872baef24f2701619835d96a3c6677dd1b3c7973` |
| `src/zombie/models.ts` | 20207 | `de005405f14d06f9cf8f05f6bb518f8b94ab845770168519f8e35bdec6aa1163` |
| `src/zombie/modes.ts` | 9978 | `19bbe3817246bc555dd8cc2b3a61ca2dc60027a3dd92f356f6b8f821f053708d` |
| `src/zombie/nativeSkills.ts` | 6540 | `7893c48405125d40437c53101470cb2a7b2645bfeb46f6c3da413baacdd0c592` |
| `src/zombie/onboarding.ts` | 14339 | `fe7ab3b6b9ff135a1741e48c878d22b2ef51594f37162cf286fa2955c7104ee9` |
| `src/zombie/opencodeRuntime.ts` | 3884 | `1a4e01058f31e2cbfea9a1bfa456944fec8e70c9f338249b2033cf0d19cd14d9` |
| `src/zombie/origin.ts` | 5116 | `6b37139ebcf59a436a05e3fb3eb28be4ad4aa195a099fe388faab9030d73567c` |
| `src/zombie/paths.ts` | 4422 | `8ccc6064f994237523070fba137e14f7f579e791002b76fe1c82d25b90e03710` |
| `src/zombie/projectProfile.ts` | 4478 | `ac96ad9939aa05bb736f03e508ed2bb7c7ac5d068064261ffc17f94abe838a3b` |
| `src/zombie/promptBudget.ts` | 2130 | `6e0eeb5d7a64190d46c1b351ab665d818e8c85f526512ae7c7739ff855afb1dd` |
| `src/zombie/protectedRoots.ts` | 4182 | `e3e163e80f06d8df30955c813f9d4241be3ddcd32a30a6efdcfbbf469de84e93` |
| `src/zombie/responseGate.ts` | 43517 | `7d33012b1593b1ccb1c3a650dfc2bf16839df52276de8397ce52719a5116d283` |
| `src/zombie/roadmap.ts` | 8538 | `3da23659fcd4e3aee5e675f4962a3c72172917d380e3a4dd868e8a406866fed9` |
| `src/zombie/runnerIdentity.ts` | 7631 | `7926e5533c287e0f757acd15623d4f0825a6eefa488379243059fd1f8ad659bc` |
| `src/zombie/sanitize.ts` | 3325 | `c65236840a4e8b9f460149d3209f995171aa3535840e8882239ca2496d5a9ac5` |
| `src/zombie/scan.ts` | 9555 | `cce5efb0b6eac0f80e3f6c990d2b7af564257d33aa6b097b15f586fef244f0af` |
| `src/zombie/scopeGuard.ts` | 1959 | `a6973d07d992084576e14387faab377ce4f9469aff2cc0bac22ca4c335ffe4fb` |
| `src/zombie/server.ts` | 110274 | `82d735e57199235e0f2c6fd47c289472d373697ae233029ac66d6e9f03b99836` |
| `src/zombie/shellGuard.ts` | 7546 | `5c77f8a4cb8395c8795dd80411b1553a884fda5c4c3f2c7de0738ce7b4a2687c` |
| `src/zombie/skillCard.ts` | 10623 | `feebc903d5ea1c22d2b7c236cc3fc3b575b6998ecf743309609a4d7d4604cfad` |
| `src/zombie/skillCatalog.ts` | 24872 | `224cd05412f6e729da834b3573e965406faef549b5f77bc07a6827b68339c8c6` |
| `src/zombie/skillLibrary.ts` | 25848 | `1f0def56b309a6f629c4c01521b8b59a50f4e6914686648c4bf8fc4f8cedfd3b` |
| `src/zombie/skills.ts` | 5815 | `0140442c49dfbe9ad7d02db80d310e314f5e126d9441dd33c4d6371894cba3d3` |
| `src/zombie/ssot.ts` | 8026 | `f75f84fcff719115775c985fed8adacf6e4cb6f5f1c3c9e46e95de10bf60b857` |
| `src/zombie/subagentEnvelope.ts` | 5002 | `fe9878734b8d461b82b08acb632be89042f9c5ac8f5c626979b08e66af13b3e9` |
| `src/zombie/syllabus.ts` | 17422 | `f065a6ad989b37a19727d5a9bd2c81ec5c5d1886f877fbd5928d845cc3651e7e` |
| `src/zombie/symbols.ts` | 29260 | `33aa0a43c11a6d7466a51c5c20f558d18fcdaecc0b5b211f83730451b0278099` |
| `src/zombie/taskClass.ts` | 4433 | `c7521c601213c06c9a335a8478bc363c96491e8b930f60e92c9fb32fc022d31a` |
| `src/zombie/toolArchive.ts` | 4272 | `97290256da7b3c85befa3501341044d4ca2c1a82913067699fb3465aed43ea65` |
| `src/zombie/transform.ts` | 3964 | `1c25f3eb1f6ecc9c8ed68b9894f2dfcffb75e233540be06b81f8bda78cc11ba2` |
| `src/zombie/uiCard.ts` | 1810 | `0eaf8118a3e81bb3b4ea75aaa30c94e60925e8e99ced3a928ed7b69f33f2dd9a` |
| `src/zombie/watchdog.ts` | 8617 | `4eb7c12c28bc6080ef224f2cc4acbc71fbf42812a46bfd69a73b65f6eedb8a57` |
| `test/agents.test.ts` | 20698 | `5fdbe8dce55f766f2b6d874f9179955e5bc556d5ef0bd4da9747cc0c10b10647` |
| `test/audit-install.test.ts` | 6800 | `50bbd3344f1913526ade85cbcf7d6c84a4990d4829c0cf39631017dd3e1305ad` |
| `test/capabilities.test.ts` | 3664 | `ec17caab25ef940f0c786b01250061a8e0ac80ed3cd893c0686ddc3103e8c474` |
| `test/cdp.test.ts` | 3801 | `6f0ef1238920a09d68174f415951da4f7e8c53b01279e90e147c3d7f315916a4` |
| `test/circuitBreaker.test.ts` | 5040 | `075d02b09d49f19206b242d8373dfac79413d90ac6211043b99b06814d5b1acb` |
| `test/context.test.ts` | 39552 | `47d13c854f71d6d9e001e493b4dc3569dbc467abc85163d519379d0800efa7ce` |
| `test/design.test.ts` | 4799 | `ce13246055690ddf813e9cc07cd6f108731b4cdd9d762f92941ea88d1b306e23` |
| `test/docs.test.ts` | 3227 | `d3d6f18053c2561701291a4b03e38cc00d96b31fcecfdec5fdc0c0a58cd5f85a` |
| `test/focus.test.ts` | 5966 | `742f344a1105fd8d85b2c674daa86755e2c9ad651ad8447e5bc70be00810258e` |
| `test/footprint.test.ts` | 7082 | `149acf4517080265e21a42a65b3692bba8ad280d0b49a050f6b3ffb6592d8662` |
| `test/frontmatter.test.ts` | 3204 | `5b20743b544ef7c3be3f77c3d9377f577c31a1f30fadc9462a4ad22760ddadc2` |
| `test/goalContract.test.ts` | 8756 | `a71c65db2e9d77a01c3a738bf026d7ffd4a03439c6d7ad399c5b61d0c3878b17` |
| `test/identity.test.ts` | 4431 | `7656158eb5b4af30939741bc4a1515095400e10a1da999bb40f2339e821ddaea` |
| `test/install.test.ts` | 44267 | `a75690844debf0372b066b586cab206d30c236fd8273a2462fa2faf7ec85a28a` |
| `test/installSpace.test.ts` | 2234 | `8d589c1d8e2423869c788c11435e0fc23be6abc5145d7b66c9fb54cc09671c71` |
| `test/intentChecklist.test.ts` | 2398 | `f5e4879f7b42be1fef95775e0d352e25b7cbacd9908a32943ac8a6823f85c800` |
| `test/intentChecklistRuntime.test.ts` | 1618 | `ddc6ac649e52e4308b36b1f7e0bc464a9986df868aefea74c7a29872a923bc7c` |
| `test/intentJudge.test.ts` | 1163 | `8afa0e2b117bf8acdc58a29b22d40878d6ffbb036678c3fce1b407318fd43ea8` |
| `test/investigation.test.ts` | 2983 | `5c21563ea63fd1a876e1f215d738b5741a687a7e71378b64d069a1b59bc863ab` |
| `test/io.test.ts` | 1737 | `5e07043c9e0b58d59687415b96a80b786f05fa574a080948fefa1ee407b4c801` |
| `test/journey.test.ts` | 8404 | `c71f74d840e8912b50ff0a7d92be56d8de99dfd894e42814c01129fab8898865` |
| `test/lsp.test.ts` | 2276 | `e6808cbdb5df0d78dd645b1b5a0e73ce64029eb2aa0e09516e585e523b673a6a` |
| `test/lspConfig.test.ts` | 5170 | `074bd54fd9163aaaa1ccdf9cbe6b647ca0c60e150cccb2553cd42330996f8952` |
| `test/mcp.test.ts` | 2352 | `b4ccdef6695d1b05082cd6ea7a1003f692daf606913e9456be1eca2c61e98fb7` |
| `test/mcpConfig.test.ts` | 2758 | `94cdd10740d1f736a34adeecd443460a038c018ecfb0edea53aeb11f40d6dcf5` |
| `test/memory.test.ts` | 6858 | `9c3f52764efacf803a5a86ba3d69cee383cd015393f62e918f8f7e9e8ab8f296` |
| `test/memoryDialogue.test.ts` | 2579 | `fc4381fc4b296b1c9b527115d3558e3ce56fff4fba4aa12e572c79e088fc8d24` |
| `test/models.test.ts` | 16324 | `62b72fb71915b5140e6eaa6e989fecefdf0c1e4832bf3642ebd9a2e2aae1502c` |
| `test/modes.test.ts` | 7940 | `d948f04895b8337ebc7a3fb9f59e8dea799571035c1a4c153f3eb4f484a290f9` |
| `test/onboarding.test.ts` | 7226 | `3caea75b2ff1b754d4f535b910a4ea143cf8d4d35c8cb3cff30a17f1ff7c7a9b` |
| `test/opencodeRuntime.test.ts` | 3366 | `bf0c644e9ffe3e572d49c3e2ccab99cf752e88f27cd4b9cf4596ddbc16434fdd` |
| `test/origin.test.ts` | 4002 | `d75f26822785389c2c9a3b1213c74555ced930c374797d2e702c80fad6788b9f` |
| `test/plugin.test.ts` | 107263 | `b68784dca817a757b9d7dd7dd4023f713a0b6c19698d844c3178e98508ad28f9` |
| `test/promptBudget.test.ts` | 870 | `0abd9683ebb78bcd0ba62bb9fd4311dff5a05356a8ffeb914484922ef858ac68` |
| `test/protected.test.ts` | 2931 | `cfb688a6c80a5cca80cb817be625684ad258ef5985adbc7a749a6e623070c88b` |
| `test/regressions.test.ts` | 3876 | `7ce8c653eabb5cd68334e6d2c2368f286349d17bfacaba1a40e6bf8e67588c79` |
| `test/repo.test.ts` | 3828 | `7a8cefac511c72ec80ce4447f94f8cb5c2a2a8c5399de997bbef76d10851d1c6` |
| `test/roster.test.ts` | 5491 | `313bcfe4ca8ee92ce8bbff950bea99eca064b3ef178e3ecdffeaa6d3006421eb` |
| `test/route.test.ts` | 7296 | `adbfe0b3569bcfb02e342e51604e7c61925ffa051704e5d765de96b1f30bd15d` |
| `test/runnerIdentity.test.ts` | 4131 | `81b07d69e405b506bb10b0ebea40241d0bc6cc1257f97ed888c14170d86e9f86` |
| `test/sanitize.test.ts` | 2020 | `caad202b8910f05c0ad655650b7fca3212242938a7d9122c7c83a6025fa9111d` |
| `test/shellGuard.test.ts` | 2554 | `43433de488ad0d9dccfc07f9a860288b88f02d67737293e8ebab5786282351d1` |
| `test/skillCatalog.test.ts` | 9051 | `ac93c08c7a44cb36cf4d46742c0f0b19362ea873447d52737ec8f840c36460c2` |
| `test/skillLibrary.test.ts` | 12573 | `5e26980bf5777dc17dd23f83b4e629591fc7e5ac9a6bf011c982867fa0062bc8` |
| `test/subagentEnvelope.test.ts` | 3310 | `093de776a3e4e20441d56e1480551587bec6359fe0671ab63209bbb7bce13092` |
| `test/symbols.test.ts` | 3929 | `7fc1034d154ef986be98ddb509b3b716500642e9a5608049e1b938d39fc834ac` |
| `test/taskClass.test.ts` | 3609 | `39029dc4d076a9c565cc39a4035d0f9e579df09d59ceabdef96a8d60dd21ab40` |
| `test/toolArchive.test.ts` | 2218 | `f8c79a781811f6f7f0813168d34c2607a04747f7a737d0cb114c5e65ffe3842c` |
| `test/tools.test.ts` | 7388 | `8d886d0a5ef05f3b8618ae6fa3ac8c76cc902db4b6454bcb115cd84da1e0795d` |
| `test/turn.test.ts` | 6375 | `cade8b537d98f3dcfed0440dfabd0e48ec22c59d7884f9babea1f9aa8448abde` |
| `test/updateInstall.test.ts` | 7593 | `e56e10b28da4c942cdb6f79b8b4ef4d67986bcc98e676a8bc006c6c9dc1f2f0a` |
| `test/watchdog.test.ts` | 4197 | `cf522fe217f804c45fc55c1b405a1f7d4cda0d4f3134c7a3388202e9a3ae0b53` |
| `test/wiring.test.ts` | 9759 | `95273942eac4d751763cec09868c2ec195d6e1e71ed8ceae54222871f9e44455` |

## Footer

এই manifest-টা নিজে hash-এ ধরা নেই। ফুটারের root hash বদলালে
`npm run integrity` চালিয়ে regenerate করুন।
