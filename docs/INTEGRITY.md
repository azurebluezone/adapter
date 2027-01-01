# ZombieCoder Integrity Manifest

> **কী:** repo-র source, scripts, tests, skills, `package.json` ও `LICENSE`-এর
> SHA-256 manifest। **কেন:** accidental বা unauthorized change ধরা। **সীমা:**
> এটা legal identity signature নয় — যে repo edit করতে পারে, সে manifest-ও
> regenerate করতে পারে।

```text
╔══════════════════════════════════════════════════════════════════════════╗
║  root  b0ad8ef4e1d839d584d129062dabf9a5c15257ccd715faaf1e1f86090af30f45  ║
║  files 290 · bytes 2818215 · base f0d709c · dirty                        ║
╚══════════════════════════════════════════════════════════════════════════╝
```

| Field | Value |
|---|---|
| Schema | `zombiecoder-integrity/v1` |
| Generated (UTC) | `2027-01-01T23:01:14.812Z` |
| Base commit | `f0d709c` |
| Branch | `main` |
| Code tree | `dirty` |
| Files | 290 |
| Bytes | 2818215 |
| Root SHA-256 | `b0ad8ef4e1d839d584d129062dabf9a5c15257ccd715faaf1e1f86090af30f45` |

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
| `bin/fs-permissions.d.mts` | 339 | `28bfee48c26c9beaa1cb944360c1a4f9114f1cd926f2802c56be74b960bb6533` |
| `bin/fs-permissions.mjs` | 2917 | `bf4c7784d0fdd7fdd500f30318d158682f0f5772915da50159a4ff80b0f761c2` |
| `bin/install.mjs` | 105097 | `d2d488ffed7d99b7c85fd50fe24f085c52fb9bb26afddf19e88b94f93b1d38a0` |
| `bin/quick-install.mjs` | 5641 | `c6847f6d2dae8c70dfb2f03d665784e2f382884585a1f6e140b232dc8432bfcc` |
| `bin/update-install-lib.d.mts` | 1065 | `009ed29ac700751f64ccfefb3c33e3a5eee2fd3c7a2a101c4d8b63d0f43ba4d4` |
| `bin/update-install-lib.mjs` | 11653 | `f0330ebf93d2c7d46cb937c9e351014c1d2bfc7b20e3972fb3920b91e96cf5ff` |
| `bin/update-install.mjs` | 33887 | `36a768ddf795687f21605bd52ab06f0751ca60c2b4d74a2ecff1f18b1ffc6378` |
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
| `docs/skills/regex-mastery.md` | 6609 | `3d989b46b9985e840c162fb2e45fb90242941d3c4105d1cc96304465c7884c5d` |
| `docs/skills/resource-optimization.md` | 1624 | `4180017cb251d46c33afae2b19b44d83ce7f52f6b315b3d0d5e0bd2bb182500e` |
| `docs/skills/root-cause.md` | 2233 | `e7d7c17627003302afa2e8ad48416d93cb4181572f451703b44dae518e34f811` |
| `docs/skills/scrape-verify.md` | 3102 | `8f1fe330a3116ef68ddbf46e7489529026cf1bb652495a6c5205fc29ccbaaa85` |
| `docs/skills/server.md` | 1685 | `0149a648a6e8b4d8104097986e6796ceb224433707f5e73c281de5e7577eb4e3` |
| `docs/skills/tailwind.md` | 595 | `d89971988125a3d5cc457034e172ca54d758d03c277e9a8b57554b7d06e38e1b` |
| `docs/skills/test-planning.md` | 2494 | `0f5f716de429fdfb778a3e8ce8a170a2201bdbd1fbb4b8d2b2e803d2936f24cf` |
| `docs/skills/threat-model.md` | 2375 | `8797750b7ae0dcece533a490321a848485f858f6f34d2028006b2b5ca0ce6ed1` |
| `docs/skills/typescript.md` | 638 | `07d314e2ab542bbfe39b5fdcfd1e4f8ebc255b61ca989c3f9970608e1095cc5e` |
| `docs/skills/uiux-delivery.md` | 3952 | `c2a66f4f4f3edbee5135b6e4b05ef82165f35baf1f9a7138c0d0f0d268394e15` |
| `docs/skills/web-delivery.md` | 4247 | `61ce13fc7897d4cb1a7bd59cfaa058ef6d94d6d7e7cb34295b179bc7e72cf0db` |
| `install.sh` | 38262 | `266facf1637e7d99f8052db65e25b1eefc83c7fb5482825e87dd6d903945cc52` |
| `LICENSE` | 1961 | `d06b8b22307bf25fa4e3dba778ad2ccc1350c2e5cd1b5e6ed40c2de25b6cd95a` |
| `mcp/cdp/e2e-live.mjs` | 6342 | `5bba9df285ffec88c07da877df772b4c7f08aeedee21adf7845e1b7d4b961a53` |
| `mcp/cdp/README.md` | 4509 | `9be4ea29ff1173489eeebf66746ce5113070b11f6c17050c6ac4bd85c9e3e559` |
| `mcp/cdp/selfcheck.mjs` | 2568 | `1379edf5498878c5d38aa39ab2d49593a3f1a8a265c3bb35e68826e9ab208c21` |
| `mcp/cdp/server.mjs` | 44133 | `1cd7d6b76b37432b349ec08f5c7b9ad409292c36a8b459b9c008f3201168b6e6` |
| `mcp/cdp/test/cdp.test.mjs` | 5175 | `939966e51585d6ed91f3ef0b97e97e93d530a20c1a1ae9027d38efc775078a26` |
| `mcp/code-intel/blade.mjs` | 2798 | `12ac79e71198c4dc3b714f5d66418397b228bde4bb789c2e44ff8374721056c7` |
| `mcp/code-intel/cli.mjs` | 6459 | `680ca3e7b0c217dc7ee84834bc0912ea2d1d0c2847e1748d4f1e016767976e6b` |
| `mcp/code-intel/http-check.mjs` | 6587 | `e2ee65a7a29b3d711cadec7d5f93ba56c7f69a5a7e3bb64637eb569225189deb` |
| `mcp/code-intel/http.mjs` | 17318 | `ae76d24ddc15be6586e79a3e233dada50842d34c0de9e58e1ac0e46a893baab5` |
| `mcp/code-intel/indexer.mjs` | 107085 | `08dd4a9c67dc9dff28de3d965dbc7d8352e4511ccf0017afcb3f02cd8ab43ac9` |
| `mcp/code-intel/phase2-check.mjs` | 7639 | `cb3caba776a83ff1ecb53a487c054c70cb59a76f7f5cc26c663993ff32a9b132` |
| `mcp/code-intel/phase3-check.mjs` | 8293 | `843839e0abca393916be63b4dc500182d5c4e46fdf58f0ec8c2c8ec7b4c9292b` |
| `mcp/code-intel/phase4-check.mjs` | 7331 | `5569b5b53c629f3c993f0b0902ec73b5874346d774b274ecc25349108dfe6eba` |
| `mcp/code-intel/phase5-check.mjs` | 13080 | `29082b26da437ff7305be85ca898771c09f45fbd86ffffba47b02bf1baecf01b` |
| `mcp/code-intel/php.mjs` | 21822 | `3adc89c95f34dc99a55fa8a9daaf7664adc6a527f5e4947145aac49f0b119a15` |
| `mcp/code-intel/README.md` | 15820 | `b811aca3eeb25d97170262b1eb9cd9ffb84db397bf85c366d4e0e05865f22e7a` |
| `mcp/code-intel/real-project-check.mjs` | 6512 | `c80ff070999c8dd18081a200f102d1e654c2d883449a1d9645c2614bbcdef9fe` |
| `mcp/code-intel/report.mjs` | 7555 | `817e5e0bda75121b718ddd681090a686eaea55aa4eda54999857b694b33f6d68` |
| `mcp/code-intel/selfcheck.mjs` | 7766 | `3edd4c2ae9c057d4f95fc81a60f087b95a8f1b544e5a78aecfc399a129eafd6c` |
| `mcp/code-intel/server.mjs` | 3014 | `ceb034f1a632287255dac6bfe0be94a0e6b76a9821bebe20211e15a985e8b8f1` |
| `mcp/code-intel/test/code-intel.test.mjs` | 22856 | `364120437138be5d0510375c6003ac8593e2d68a5b7054c4ef6e8d77b36c1547` |
| `mcp/code-intel/test/fixtures/laravel-app/app/Http/Controllers/Controller.php` | 70 | `e8ae1d379d50027fd478b2f00f4b0f211fcc2290606bb941f17251a651276e1b` |
| `mcp/code-intel/test/fixtures/laravel-app/app/Http/Controllers/PostController.php` | 271 | `38b63bdb7a2979f66747e2c304a6bfce294b2f0b684727c3a25a9f3e7daad56b` |
| `mcp/code-intel/test/fixtures/laravel-app/app/Http/Controllers/UserController.php` | 645 | `046adeaded48219352272b2e6300bee9b7a5af980b77df3fa55e8ce46326fd6d` |
| `mcp/code-intel/test/fixtures/laravel-app/app/Models/Post.php` | 267 | `1384a23c1bacd614ee36d56d76037ef7540ed7c09e007eb9ceac34583ec6a072` |
| `mcp/code-intel/test/fixtures/laravel-app/app/Models/User.php` | 227 | `d44864070352e10e2be3d433cef561d330522334aee181a5802a5bc55d12f649` |
| `mcp/code-intel/test/fixtures/laravel-app/composer.json` | 221 | `9225368f01bcaea8d1499b4f80a0f4712b505dfcb8427dca3cb845ab92d2efcc` |
| `mcp/code-intel/test/fixtures/laravel-app/config/app.php` | 161 | `f46c08ff19a94864bcd3e0a9651e20901f87b0e57ecb914ed8ab0c6e14e6bb34` |
| `mcp/code-intel/test/fixtures/laravel-app/resources/js/users.js` | 432 | `e7ddfc731e0ee14396485090314400b4a6b2d43437977b323825002fa6bcdee0` |
| `mcp/code-intel/test/fixtures/laravel-app/resources/views/layouts/app.blade.php` | 133 | `4f0aac811d7539a9d3b8793d75de2bd9865832df5652e9faff8689f5b7884d77` |
| `mcp/code-intel/test/fixtures/laravel-app/resources/views/users/index.blade.php` | 214 | `97f8d9df3abcb93e9aafcf4a07cedfbf4c49e2bed0cad152eedd05cfef798276` |
| `mcp/code-intel/test/fixtures/laravel-app/resources/views/users/row.blade.php` | 93 | `c7fd750688b8d2375a1a607b4cd8621c661e3ef70d5089bd33dcd745b1def44b` |
| `mcp/code-intel/test/fixtures/laravel-app/routes/web.php` | 714 | `f07987664c49c52364bf3bd444c760b705fdbb039a1fcffb3589d1c46ebc63aa` |
| `mcp/code-intel/test/http.test.mjs` | 11585 | `65f3eb613e5432d4fd3efde9ef34aa14f00183e4dd83b77efbde78dfb4b459ac` |
| `mcp/image-brand/e2e-live.mjs` | 2781 | `8ae7c8c7ce022cbb80f049d56aeec5719dfc69cc90ee87c3aed8006454ebc04f` |
| `mcp/image-brand/fixtures.py` | 1731 | `bee4ffeed922dafa6a11c47dfca4ff1c9e647dbf12038cc8cff3d6d31ff1ea44` |
| `mcp/image-brand/mcp-client.mjs` | 296 | `131a4fcb5d60dff790af5ba3aaedd9d919cea7ea96140e73c4d616947925fbd6` |
| `mcp/image-brand/pipeline.py` | 26973 | `8c358d461af230b12a6a05af3696fb320e08d1ad6f6d4101e9dd231f2f433d0c` |
| `mcp/image-brand/README.md` | 9487 | `ff977c0a815c52d7529a18d05422d4c26eeb941aeeca1416181049feb2da3ba5` |
| `mcp/image-brand/selfcheck.mjs` | 3386 | `d57ffb1a1205eaa301eb9d067b10093e51aa3a7f96c61987a16dab12f1a0ae3c` |
| `mcp/image-brand/server.mjs` | 46302 | `732d101c9df2739b3b81e30cb799ac371b4fc93d1ea89421b2fad0157dd60847` |
| `mcp/image-brand/test/image-brand.test.mjs` | 6621 | `c4613c3755ccbdfdd1f34306947fe55bf0b1f14f184c7c0b018772308714176e` |
| `mcp/pdf-reader/fixtures.mjs` | 1709 | `bf5b8808d5abcedd4f9148e6bf580ee7fe9d7d7be1d4e1794219dfe1b0267a46` |
| `mcp/pdf-reader/README.md` | 2040 | `74137097c8a742be0b33ae21b7c49260587257425b6b6b63ec384720f3b9b243` |
| `mcp/pdf-reader/selfcheck.mjs` | 1654 | `3d39dd57d68b9f57b298c3e2747c1d7b6c3024c56202f6749184a186b8993f41` |
| `mcp/pdf-reader/server.mjs` | 15690 | `c3b43d998654f8f684e5da7e6fca1a16e980a52157a9ec316fd90f6947236cbe` |
| `mcp/pdf-reader/test/pdf-reader.test.mjs` | 3654 | `a350d0f59fa1d3a33e77b9ee4618bd444b001f62c8b91cbb0b28e60503390a44` |
| `mcp/public-api/README.md` | 4109 | `750438f9e795c5d1676a71eb7495e3e3146180258766445eca8f5f2f51ab1bae` |
| `mcp/public-api/selfcheck.mjs` | 2649 | `cd5083dbd0126e4f641c54f1d715c3ac6c48f6434a87ee5516cc9e3ed226f58f` |
| `mcp/public-api/server.mjs` | 3188 | `709ded85e81ecfb16c9df0650735e22a7bc9327383be133720e72c0e3bd54e3e` |
| `mcp/public-api/sources.mjs` | 17540 | `e3375fbd4bd17ee2fcaf32ea4ee4f58b209cc58667c9b404e3389534a89db560` |
| `mcp/public-api/test/public-api.test.mjs` | 3599 | `eb0ffc399dfab82869c693130792b2da6c911e27126cffc8f4fbd5619c26ebd1` |
| `mcp/shared/client.mjs` | 2609 | `acc65207ae92b58082f2ff1df8570d076c710b5303a6ea7fe51f6ac1a62c088c` |
| `mcp/video-forge/fixtures.mjs` | 1695 | `8c45dee75aa8c410f91a9149a6a20c582977274a2637b91e932aa2f2c6ac50ac` |
| `mcp/video-forge/README.md` | 5206 | `d14ebf6a6ff30d964eb25c2469a191908916cf19f6e530f3f177dfae2e71fc3b` |
| `mcp/video-forge/selfcheck.mjs` | 2158 | `ac751e50200e0bd731809f43bc00c08f9324d9d8c2debe8cbd260e8595bc914d` |
| `mcp/video-forge/server.mjs` | 47416 | `5721740fb9cd2ff7fe885c1a56a32dba1258e21286f66394bd22714ca2a2b9f5` |
| `mcp/video-forge/test/video-forge.test.mjs` | 6892 | `68b0623b11a58d5355e076c410930069b4de88c63d118fff1853ec121e50f9e9` |
| `package.json` | 4781 | `179fedf4a605b07ac22c26d21f6d82bd0f5ef8a148a9e5739ba618c73cc2b19c` |
| `scripts/agent-handshake-check.mjs` | 18704 | `3244ed2c2102918a92455cfbe5dce037e51e1198eaf031409454d4870b1f67ed` |
| `scripts/agent-model-sync-probe.mjs` | 8715 | `9c4035817fe57f01543fb348a334a6e161f31a9acecdfed4d8ab366e5c738607` |
| `scripts/agents-check.mjs` | 7085 | `de171847ffd8c88391fdb42cde71ae8bf17b8cb39e800471dcd2d65521179a39` |
| `scripts/allow-always-check.mjs` | 3138 | `514642a97a4f3a3a3f67b68789d8b2e1665680d2623e79d14ba640c6d395c257` |
| `scripts/audit-install.mjs` | 13124 | `df30d9a12b60601208cdcd1cb1653e5fc7c880c359c613a177f29a201f46ad47` |
| `scripts/check-claim-gate.mjs` | 6516 | `17a5e142e5270c99bc11683944012a2e1b77ce67a48d7b1db91b955256ca8343` |
| `scripts/check-clone-install.mjs` | 8970 | `5a99ce11bd051fc682c66e0e9c80d8e6f67a02addcd08dd63bae1019d44ad3c8` |
| `scripts/check-install-assets.mjs` | 6538 | `2ebbd9ec3122f9ca50ef1501bb8c878b686ed970445ef02f46aadff2d0f445f0` |
| `scripts/check-install-surface.mjs` | 11007 | `ce6ee7a9ce7c93e81b530b2af1e5aab2a12ea2ad2d288d064d6ab9cd2ae76486` |
| `scripts/check-journey-ui.mjs` | 9897 | `f26d170125dec159aef5253700ab31cc183f541e3faeb233e031c2217574ba31` |
| `scripts/check-regex-mad.mjs` | 3664 | `eaf4766628a6e1dcddcb5345954cd83bd83235392491ed045995666084bb7534` |
| `scripts/check-release.mjs` | 13130 | `b1d2764768afab94b74ebe272ac903ac77a2a48abb9df6d81528100de78795f1` |
| `scripts/check-skill-library-yaml.mjs` | 10759 | `9f381d6eb1909629eff70d925239291b34391731b35d853ecf4c3426766ac357` |
| `scripts/check-ui-surface.mjs` | 8654 | `5018a242fe79862ea483a274af20e0b5033a62b3328e3fb1c8035c6ef8ed5180` |
| `scripts/check-word-control.mjs` | 4344 | `6dab7bff7f4d54a4471571ad4b1f1d30bf9ec71e01ca1455aca54cf1f9275a67` |
| `scripts/configure.mjs` | 14554 | `2942e8901fb43ebf75149ec29a2cf8429889f02a6e6e8d05e264e6e3ee5c87fe` |
| `scripts/docs-check.mjs` | 779 | `391e4b5f418b6357a67bba6019b2c2818fb3e86889a4eaba0722dc49802917e7` |
| `scripts/e2e-install.mjs` | 16829 | `74eb2d010aedc995ac3f2cd0edc99fcbdbcc3581d348e25fbeea0a22774dff20` |
| `scripts/e2e-modules.mjs` | 11543 | `1694ac11608f0d270a9d4f9b4495477a6faca49a75394f9ea5d639845eeba8a8` |
| `scripts/finalize-probe.mjs` | 4698 | `ed5db5c8fcad94430a996a2897087e78bd03c19613784fc61e8480e656d8f9a8` |
| `scripts/five-steps-probe.mjs` | 7003 | `f212a94be2e512963b5a5721797880c006089327efe6f8c02b7d26b5d70362da` |
| `scripts/identity.mjs` | 4504 | `a657c0dc185b5580f0aac3baa631e2e18121e59cf0e343aa29a508c313023729` |
| `scripts/integrity.mjs` | 10412 | `a3a5b5088aa601a1753b1032e21d390ada5b9b32ed4a54de8900357c488a9515` |
| `scripts/live-agent-switch-check.mjs` | 23721 | `e9b785b06b1c79ece12b599ab6fcc968dffe9e01614b55b22ac1577d98ab2ce0` |
| `scripts/live-e2e-verify.mjs` | 4903 | `972be24c45aa5ac073276c788e0a1ecbbb3b70e482501416f667a47e5a475bfd` |
| `scripts/lsp-diagnostics.mjs` | 8920 | `9ee3431929bf4fec4e39d822e0a1876380229fda3408b7fa8c2f326a51ab4121` |
| `scripts/lsp-probe.mjs` | 7294 | `77f7d44d6529d2d73376c4ca09053c046d3209af0b90ec1da5fda2335c4fe7ae` |
| `scripts/merge-probe.mjs` | 4829 | `434ee159ce6937301fe3f22918b238c8e991c570c26a6e6157b5736c73d9a1dd` |
| `scripts/modes-check.mjs` | 4348 | `b8bec62337a97d6365cbfc9a0b022ebb470eff8d2c3736c70faa049e5c07626c` |
| `scripts/session-backup.mjs` | 4363 | `3be5c802b662f1c1b57c9fc0fad0fb196cdb11d64923d06b86348f5015771f63` |
| `scripts/setup.mjs` | 13155 | `e94736e71aaebd3560c5d9636dc6a994a611f023edbcc779e3bf5c28b742a24a` |
| `scripts/symbol-probe.mjs` | 3452 | `f9377dbe1d9f199a6d0a139ee46dc2ef4708fadc2dc1441ae5475c550dddc8fe` |
| `scripts/verify-agent-route.mjs` | 8008 | `64647a5b434d85fc8d0bc5d31dd610a2a3df0f5a75624aead0265b27dd5f5a84` |
| `scripts/verify-wiring.mjs` | 32415 | `d735d39c257c439fef391f9c2a7910451e9bf2bfd9e453f61e6f71e16fdb82d4` |
| `src/agents.ts` | 14212 | `3186c7febb28f1bc11fd12531aba9c8766b4befa3228cac157d7f8567d63422e` |
| `src/agents/base.ts` | 11726 | `2731034fa79147f6230e84583bbaa19e9ac367623656aa4d0b6f3331a39fe11a` |
| `src/agents/brishti.ts` | 2713 | `7ec8b525dbf036f008de736558665569b8ddc0ae4a069ec28afec677b4e44bc4` |
| `src/agents/build.ts` | 3007 | `4f9333ef7cbccb362e9badf15a5189153455dd26c83869112530fd051149d17d` |
| `src/agents/core/codemode.ts` | 494 | `d0d2f2762107f337bd51f4d766eec70ce76ef25ad4fa4f9061b38670b1f2a506` |
| `src/agents/core/instruction.ts` | 1582 | `77df0007cf3be8e0b574b9c07027412cac36e923e1caa2b078aa8005d5db4320` |
| `src/agents/core/instructorMode.ts` | 543 | `4cfad2f6ddb8c9f980d1b6c4340ecedf786ad2bea7cb369dbb254e1c1fe6caef` |
| `src/agents/core/skillGuidance.ts` | 277 | `f98116b5ec14b33f71f24b505d109022ad40152b40e9801288a2353fbb6ba912` |
| `src/agents/defaults.ts` | 12328 | `c948479cbb003b07b14039b4af0dd60315f6fee24f0713ccf5ae74dfa7e68543` |
| `src/agents/domainRouting.ts` | 4216 | `6da1fa01acdfbbb4bf0faffa8bd6d1bcebb12b900d5a762d95a90e2c13aeb652` |
| `src/agents/domainSkills.ts` | 3308 | `8d575afe2979b656043dbc9d28a9dd74c119779670a301823f8cdcfe175da2ab` |
| `src/agents/halim.ts` | 2656 | `58292f77dcf613583fa4270ca83f8d9211c86663fa5a857eca6f0b7d90652aeb` |
| `src/agents/index.ts` | 4654 | `b27e50d2f080569a819d5cf0b902ea2924072a19ee87a92de0db1978e8001613` |
| `src/agents/intentJudge.ts` | 159 | `26112334f7758b1c189c255dc76b68850666ffc3e5ec52a0a9354306a1debdd6` |
| `src/agents/jarin.ts` | 2591 | `8d807b6228e6e7af653a717415bfeaffb3a40f9ff49a0518b64bcc8ba8b1d8a3` |
| `src/agents/majnu.ts` | 2538 | `3bd9ed0963318ad7187e231953e385c157de468d536ddfcf8b59f03e9e4f0583` |
| `src/agents/manu.ts` | 2667 | `ea98eb90b2180a78f5e8fe2a49f0b8c05a5ebf0b86587405513d0219963fe948` |
| `src/agents/nila.ts` | 2379 | `dbda54edb2a2bc62aba232001ef257abdd03cf784db01c650044731437d966fa` |
| `src/agents/plan.ts` | 2847 | `1240efb3e82887c6e688e0a0aca5d0a4578641387cef7efd481da7bbf3ca555c` |
| `src/agents/rashed.ts` | 2467 | `80eafed5e698781f9e0042e5ada488d3a1cc9a904dcef8be2ecbbbafd13a4330` |
| `src/agents/regexmad.ts` | 2796 | `8fd083559be3f978f768d4fb1a3163963f5b67aa933684e9d25931fc16748ee8` |
| `src/agents/route.ts` | 15595 | `5d3a2477a6ffd41d905ce2d379190fdaeda750c0a3bea2cf47de6078f46a93d6` |
| `src/agents/runtime.ts` | 11195 | `cf3e197400a244df0e6c0aa18f7bf3f2a49ab572935c7a46d8fc5fcb281cfb0c` |
| `src/agents/shared.ts` | 8602 | `8d77562714f52ba5174f9ce8e48d657220cc3b77d50753e22cc9e0f44490599f` |
| `src/agents/tuhin.ts` | 2408 | `6266848eabe064a12df4ea9982b4edfbf32eef4f4467400057c05fb83cac57dc` |
| `src/agents/turn.ts` | 4186 | `155a2aa1320138244baacc91f46474f225d06847de9f84a7fe0cb2e30e090ac7` |
| `src/agents/types.ts` | 4748 | `d4cc2046fe0a148a7e67b11a7435542fef8ca1ea050e0ae29dd6a2f8738e1dc8` |
| `src/agents/zombiecoder.ts` | 2972 | `d93b9d71ec3d37eae7ac92b0fe62a0c85debb3d9bc93925409f0ec6da93b4021` |
| `src/ethics.ts` | 13068 | `654d01da294a6c89f3268d1c692cc64205fae453e2afe9a717a2cfce885f18dc` |
| `src/generate.ts` | 6365 | `cd055ec2c0b40e753499298ef2434a4e1e9e6e470385b368a761a3abdbb6da90` |
| `src/identity.ts` | 8646 | `eab982adf84ba34a2b948fd401a951c51be715f1db0c612f976b1fc635ca0888` |
| `src/install/space.ts` | 3813 | `098fe34dfe34003f1ad66cb1e6aa32f4ef8415bc9d81f198c61776fbd31f4931` |
| `src/plugin.ts` | 142533 | `7cb0a98323049f2ba29e432660d0e33906c1ad9d1e4fe357348763c48ac45074` |
| `src/roster.ts` | 11529 | `d3fa7a594a46aeda0558adb4a8630353f7bd182f38a99c604db82d77b97745a0` |
| `src/runtime.ts` | 16354 | `dcfed2f567bc6ef28b4f983cb6ccff02b5200f95bec286084d18c7f7b182bc30` |
| `src/zombie/agentBinding.ts` | 16873 | `0a69c66386c54cbd92a6867563cc6af1087aeba94ab42ea76a26ec58c792ba06` |
| `src/zombie/circuitBreaker.ts` | 10766 | `a79b0d9a5958848cdc2249cc4658487b6f584c5cd9d8c34cc28fe251fd43b720` |
| `src/zombie/claimEvidence.ts` | 6484 | `ae9a10c7ee9ae9d3192dfcef9b0ffe1e4c5f6313805ca6f6073a829a14540413` |
| `src/zombie/context.ts` | 39968 | `b9d3d2945a8f8b006c59bfe0781513509275dd8261d0a190552c19a12c923c35` |
| `src/zombie/defaults.ts` | 3737 | `8343aa089d2fd9b8d4995f600f413dd5e4f650e4351c966583ae26e3552b7ec6` |
| `src/zombie/design.ts` | 13478 | `7374301b4ebc6d5754456c7396cc85ee7cda6c599aa8c2d8a3c4e4cc7a83d3d0` |
| `src/zombie/docsConsistency.ts` | 5251 | `559d0e193d2dc7fdd63fc6a73004d5cb9927948bfa5587db0b7103ed8275070e` |
| `src/zombie/focus.ts` | 18703 | `627691d4f34c2593263e12b40461c48e48c129f3ad7b08e8ababdbd596904b7f` |
| `src/zombie/frontmatter.ts` | 10771 | `97a5c91c10c8edf838b7e6d47ad2549874885c0316254c3457434ceff0f07b16` |
| `src/zombie/goalContract.ts` | 19117 | `f72916856bc67d7d3180434ba5350aeb5b124a0ee1e71b6b9400cd5088b38d33` |
| `src/zombie/intent.ts` | 1358 | `a84a333928237442d0b6b7e558cf59bfb953f8d3d1e2f0247ce58a876f50da2e` |
| `src/zombie/intentChecklist.ts` | 12404 | `6b304200c068e441e28451b0cb1ce65a4097878f0fc9dd4c171b070a9f0096b0` |
| `src/zombie/intentChecklistRuntime.ts` | 5911 | `d1614821a8b1a27a5f9b184424a0b28854aef32eb8d437965efb03bd67b5c645` |
| `src/zombie/intentJudge.ts` | 666 | `d1feb46c30df40cf57c3679f22112257c9feb3af747da06c2b97c8fd899bb748` |
| `src/zombie/intentRules.ts` | 4102 | `e7738341763a03b57a113bf0d7ba04b7b54258f0e2f81b07df47dae0be854279` |
| `src/zombie/investigation.ts` | 8389 | `3c623a27de50d78ec47fbeba309c3cd21387e344c68b0fed63a5bf6eb52353e4` |
| `src/zombie/investigationPackage.ts` | 6972 | `37d3fe819da4200e7ed2507e9a1bb00aae0155bb9450c1786f60d2ff6f112cc7` |
| `src/zombie/io.ts` | 5501 | `ea1e2e86293380c1af37d143ed53fa231d824022a42d95c0c8aebf5542c255fd` |
| `src/zombie/journey.ts` | 10352 | `33575086bbf5c868d1575b9630782bc70ed56b23422eea37d1a3f5ead3c6da2b` |
| `src/zombie/lsp.ts` | 13112 | `4ad4e476d20812de3f93bb8182d535cd3e1ed2764a8e117083daa9511cb25604` |
| `src/zombie/lspConfig.ts` | 7794 | `afcb29b0335f0d693780057eedb9db4f37310b4dddde1b083d5b972f0bf7f66b` |
| `src/zombie/mcp.ts` | 5564 | `2222d1adb6307c9767ac7392457acd25cf991c9130559825cc5ab383d6503b8a` |
| `src/zombie/mcpConfig.ts` | 3171 | `75b82836105f6d2fe16a42d90c2de5c72efd7043b5e5f127243f6769e15baaf8` |
| `src/zombie/memory.ts` | 13665 | `6b2a6a52ad2965b37bfcc605872baef24f2701619835d96a3c6677dd1b3c7973` |
| `src/zombie/models.ts` | 20207 | `de005405f14d06f9cf8f05f6bb518f8b94ab845770168519f8e35bdec6aa1163` |
| `src/zombie/modes.ts` | 9978 | `19bbe3817246bc555dd8cc2b3a61ca2dc60027a3dd92f356f6b8f821f053708d` |
| `src/zombie/nativeSkills.ts` | 6536 | `7563f9d51a37afe5a1d6c2be02b000d7a2b970ceff07d8dfcf3d8e27b260bd40` |
| `src/zombie/onboarding.ts` | 14339 | `fe7ab3b6b9ff135a1741e48c878d22b2ef51594f37162cf286fa2955c7104ee9` |
| `src/zombie/opencodeRuntime.ts` | 3884 | `1a4e01058f31e2cbfea9a1bfa456944fec8e70c9f338249b2033cf0d19cd14d9` |
| `src/zombie/origin.ts` | 5116 | `6b37139ebcf59a436a05e3fb3eb28be4ad4aa195a099fe388faab9030d73567c` |
| `src/zombie/originFlag.ts` | 5084 | `ec165ea1185f5f240784aaa925fcde9e3f9b2343ebf7bc7535b69f0532a9e215` |
| `src/zombie/paths.ts` | 4720 | `9bf49889e4cbf667afaf5da22dccd025748a4615ac3bf174776f806716358508` |
| `src/zombie/phaseGuidance.ts` | 4296 | `8bca56b4ea2ee96e6371a8ed98061f03702f9c584bdf00db08c89e111eb9c87b` |
| `src/zombie/projectProfile.ts` | 4478 | `ac96ad9939aa05bb736f03e508ed2bb7c7ac5d068064261ffc17f94abe838a3b` |
| `src/zombie/promptBudget.ts` | 3582 | `1fd00df3178174111b2708f95f10fc6534cd9043443caa5765c166e7e6554139` |
| `src/zombie/protectedRoots.ts` | 4182 | `e3e163e80f06d8df30955c813f9d4241be3ddcd32a30a6efdcfbbf469de84e93` |
| `src/zombie/responseGate.ts` | 48008 | `169076c2d4aef11aecad27fac53a46eeed82633c8cba1e29aef0eb9c8059b688` |
| `src/zombie/roadmap.ts` | 8970 | `61aa7dac63099d76ab8675856f492b821e5f869ecbd519a4654cebbd2da4590d` |
| `src/zombie/runnerIdentity.ts` | 6619 | `3cbe1c4a7df0d5356ee9a29c03ad5eec7893e19b83391727c30adf021416c44f` |
| `src/zombie/sanitize.ts` | 7345 | `3c29b994fbbadb99718227e3bd2b8ce3d12525dcd2696cec6b1533c3ef9c6de7` |
| `src/zombie/scan.ts` | 9555 | `cce5efb0b6eac0f80e3f6c990d2b7af564257d33aa6b097b15f586fef244f0af` |
| `src/zombie/scopeGuard.ts` | 1997 | `38f95e56a3d94cb2e7f41d7ec81aa4f0ed93c0b04a8975b5be04067330ae354a` |
| `src/zombie/server.ts` | 123758 | `3ddb5131824bf4ef9fac7806a8b7d0442409ee8c2a541277909567f21c25029c` |
| `src/zombie/shellGuard.ts` | 7560 | `dcf7bd2d32fa2606e1aaa18acaab3d6a60dcbdbf1081b9f07c8072c663038ef9` |
| `src/zombie/skillCard.ts` | 10623 | `feebc903d5ea1c22d2b7c236cc3fc3b575b6998ecf743309609a4d7d4604cfad` |
| `src/zombie/skillCatalog.ts` | 25307 | `dcb6ef4347f2432f1927fcfd1bb0dc9b17f45ae558e9a8dceb9475d62a62759a` |
| `src/zombie/skillLibrary.ts` | 31351 | `af6f3fb9a6bddaa8665ba3fa42da090a9b6079a7d1395c28a5c87a7cff213e84` |
| `src/zombie/skills.ts` | 5815 | `0140442c49dfbe9ad7d02db80d310e314f5e126d9441dd33c4d6371894cba3d3` |
| `src/zombie/ssot.ts` | 8026 | `f75f84fcff719115775c985fed8adacf6e4cb6f5f1c3c9e46e95de10bf60b857` |
| `src/zombie/subagentEnvelope.ts` | 5002 | `fe9878734b8d461b82b08acb632be89042f9c5ac8f5c626979b08e66af13b3e9` |
| `src/zombie/syllabus.ts` | 17882 | `2f4158430c145ede2742e1b5731bdb7dd65d0c1c240c95d053dd2c4d006c5813` |
| `src/zombie/syllabusCheckpoint.ts` | 6569 | `1c8731ecd8725e05d1b47268147d7bf05a5cb88bdbc46430172e659b2232cbdd` |
| `src/zombie/symbols.ts` | 29260 | `33aa0a43c11a6d7466a51c5c20f558d18fcdaecc0b5b211f83730451b0278099` |
| `src/zombie/taskClass.ts` | 4433 | `c7521c601213c06c9a335a8478bc363c96491e8b930f60e92c9fb32fc022d31a` |
| `src/zombie/toolArchive.ts` | 4272 | `97290256da7b3c85befa3501341044d4ca2c1a82913067699fb3465aed43ea65` |
| `src/zombie/transform.ts` | 3964 | `1c25f3eb1f6ecc9c8ed68b9894f2dfcffb75e233540be06b81f8bda78cc11ba2` |
| `src/zombie/uiCard.ts` | 1810 | `0eaf8118a3e81bb3b4ea75aaa30c94e60925e8e99ced3a928ed7b69f33f2dd9a` |
| `src/zombie/watchdog.ts` | 9175 | `ec67e8993dabd9669c8d8d0262e0eb496e4c758fee67719c6fccd5f11f4031ec` |
| `test/agentBinding.test.ts` | 8142 | `ceefeb93e444a25bb6e3df43d7f7f13db49f3d99309dce4d6a508c7d0dad365c` |
| `test/agentHandshake.test.ts` | 5799 | `305ece7711a4593e723eb875bae655e1a7c955db3d6cacbcabf1880b3a85edd7` |
| `test/agents.test.ts` | 24697 | `a368eeca83ce27d828ccfe3c4c96574862519cdb218949ceb636cd3dae9d5548` |
| `test/audit-install.test.ts` | 9908 | `5cae60160ff3945cd17705fdf06184bb6aec3eb02e57780e7c44fa6fa14a24a8` |
| `test/auditFixes.test.ts` | 8170 | `91792b3529e18042d4680c4a1acf747950d8179479a6a173b213516edd09c426` |
| `test/capabilities.test.ts` | 3782 | `1fd38b9b6bb091e910bf24dccea873fc155849a2ddc3338bf0df2e3a82c4466a` |
| `test/cdp.test.ts` | 3801 | `6f0ef1238920a09d68174f415951da4f7e8c53b01279e90e147c3d7f315916a4` |
| `test/circuitBreaker.test.ts` | 7614 | `56487635f5ce536be5324e3ad314bda06052e8e4d7f9c8d048c4bfb3ccb5610d` |
| `test/context.test.ts` | 48157 | `713ea080b8090b3ac90fb873f5e43e0b69f300325c1872b524db884c5ab52522` |
| `test/coreInstruction.test.ts` | 3957 | `a81d8842414cdf53286716854119432f641162cb4d29bd44941f4cf6fed46130` |
| `test/crossDirectoryGreeting.test.ts` | 8534 | `9a31a4995a2c83dc3140ebbd201a60675f1254cd763fcc3593628534b5f66e39` |
| `test/design.test.ts` | 4799 | `ce13246055690ddf813e9cc07cd6f108731b4cdd9d762f92941ea88d1b306e23` |
| `test/docs.test.ts` | 3983 | `6b9b5b2666fad5f6287a0f7eb2371b4bb14dd5cdd5081089d1b8a6011a066a0e` |
| `test/focus.test.ts` | 6779 | `76f030c2c82976404b5af1b69355e78f1cee99a053c067730d517c0a5f3d4d2d` |
| `test/footprint.test.ts` | 7082 | `149acf4517080265e21a42a65b3692bba8ad280d0b49a050f6b3ffb6592d8662` |
| `test/frontmatter.test.ts` | 3204 | `5b20743b544ef7c3be3f77c3d9377f577c31a1f30fadc9462a4ad22760ddadc2` |
| `test/fsPermissions.test.ts` | 3820 | `19f52bb825ffa61a142f7e087eef4bab92be23822131bef450a962a46cc4527d` |
| `test/gapFixes.test.ts` | 6848 | `a18cd979829efb71c07e93e3d4221780cc8dbf6931d3ac1772de96818fa223fe` |
| `test/gateHardening.test.ts` | 5725 | `48df94e0637ed4b3652287d913a244683cb0ce363f1ef8ee2da93091fdbe4bca` |
| `test/goalContract.test.ts` | 10416 | `1bf4ba359ae9c3d87ca8803495ba0ba1ca5182b3ab14d85c10b78fa98b3d81d0` |
| `test/identity.test.ts` | 4637 | `94c80faf27ae8ba14eada05d9cef44875e3b44493ee3056aeabbd948d28e930e` |
| `test/install.test.ts` | 51657 | `51eb818a1b3d2303f5d27a1181c80d1d47c2f732da58b6ba3692e9baea04977d` |
| `test/installedCoreSession.test.ts` | 6006 | `8bcefc837c86c82ad9ed5bd75d6826a98a0756670e8360df57d6cd9087cd511d` |
| `test/installSpace.test.ts` | 2234 | `8d589c1d8e2423869c788c11435e0fc23be6abc5145d7b66c9fb54cc09671c71` |
| `test/intentChecklist.test.ts` | 4001 | `4996a17c6123e6ef488c9cfa0751ec2b3a1596927811263b3b8d2f4a9ab44189` |
| `test/intentChecklistRuntime.test.ts` | 1618 | `ddc6ac649e52e4308b36b1f7e0bc464a9986df868aefea74c7a29872a923bc7c` |
| `test/intentJudge.test.ts` | 1163 | `8afa0e2b117bf8acdc58a29b22d40878d6ffbb036678c3fce1b407318fd43ea8` |
| `test/intentMonitoring.test.ts` | 8065 | `17624da75db96a3971944adae06b6047f49c62ff4287b1ef017a0544730ff800` |
| `test/investigateAccess.test.ts` | 4998 | `14cd2ac4894cee49149401e4138ac3d91b45ebd7fc779104051fb780347d11ce` |
| `test/investigation.test.ts` | 2983 | `5c21563ea63fd1a876e1f215d738b5741a687a7e71378b64d069a1b59bc863ab` |
| `test/investigationReconcile.test.ts` | 8707 | `f15ecfadeb288dda772d521bd3cdb6b9eb9c69e053028203b53413cbe276549e` |
| `test/io.test.ts` | 1737 | `5e07043c9e0b58d59687415b96a80b786f05fa574a080948fefa1ee407b4c801` |
| `test/journey.test.ts` | 8404 | `c71f74d840e8912b50ff0a7d92be56d8de99dfd894e42814c01129fab8898865` |
| `test/lsp.test.ts` | 2276 | `e6808cbdb5df0d78dd645b1b5a0e73ce64029eb2aa0e09516e585e523b673a6a` |
| `test/lspConfig.test.ts` | 5170 | `074bd54fd9163aaaa1ccdf9cbe6b647ca0c60e150cccb2553cd42330996f8952` |
| `test/mcp.test.ts` | 2352 | `b4ccdef6695d1b05082cd6ea7a1003f692daf606913e9456be1eca2c61e98fb7` |
| `test/mcpConfig.test.ts` | 2758 | `94cdd10740d1f736a34adeecd443460a038c018ecfb0edea53aeb11f40d6dcf5` |
| `test/memory.test.ts` | 6858 | `9c3f52764efacf803a5a86ba3d69cee383cd015393f62e918f8f7e9e8ab8f296` |
| `test/memoryDialogue.test.ts` | 2579 | `fc4381fc4b296b1c9b527115d3558e3ce56fff4fba4aa12e572c79e088fc8d24` |
| `test/models.test.ts` | 16324 | `20b6b35970c1e64ec6f38bf70f1d465265082c41d35d937334b4789159b060f5` |
| `test/modes.test.ts` | 7940 | `ce86f7498c947786b3cf5571989ae03157dd7f49bdc8e5de70b1d897bf430591` |
| `test/onboarding.test.ts` | 7226 | `3caea75b2ff1b754d4f535b910a4ea143cf8d4d35c8cb3cff30a17f1ff7c7a9b` |
| `test/opencodeRuntime.test.ts` | 3366 | `bf0c644e9ffe3e572d49c3e2ccab99cf752e88f27cd4b9cf4596ddbc16434fdd` |
| `test/origin.test.ts` | 4002 | `d75f26822785389c2c9a3b1213c74555ced930c374797d2e702c80fad6788b9f` |
| `test/originFlag.test.ts` | 7255 | `89df2c3225e700fa047d6c452194bc0d21b5d389eab898347fcdcfce8a2a2871` |
| `test/plugin.test.ts` | 130394 | `93c5ccd941c980a300ad2995688720b1e5bb59aaa81017fcf0eb85d5c4452526` |
| `test/pluginHarness.ts` | 5485 | `ae4ae8d97f28cff650d3509ef3def08139b12ce6bad87d560592e8021d7c6e31` |
| `test/pluginSingleEntry.test.ts` | 10853 | `f92db5eee96a5ba5198dcb09604864ab1571ab74a6afcd9982b71b05b49a2865` |
| `test/promptBudget.test.ts` | 1018 | `d9f7941676e2f5f9b361210ea15dfb35db1200e64cdd851e643595d10db4533c` |
| `test/protected.test.ts` | 2931 | `cfb688a6c80a5cca80cb817be625684ad258ef5985adbc7a749a6e623070c88b` |
| `test/regressions.test.ts` | 3876 | `7ce8c653eabb5cd68334e6d2c2368f286349d17bfacaba1a40e6bf8e67588c79` |
| `test/repo.test.ts` | 3828 | `7a8cefac511c72ec80ce4447f94f8cb5c2a2a8c5399de997bbef76d10851d1c6` |
| `test/roster.test.ts` | 5624 | `c5746968480ae56ea9e4dab72dbcb5a1038c5f9b3a0a1a5dd571f64ff6f8fe9d` |
| `test/route.test.ts` | 7296 | `adbfe0b3569bcfb02e342e51604e7c61925ffa051704e5d765de96b1f30bd15d` |
| `test/runnerIdentity.test.ts` | 3901 | `5d21b306c7c8d7213395619b623f584f82ff4ae86089156eb0f0871e0893bad7` |
| `test/sanitize.test.ts` | 2020 | `caad202b8910f05c0ad655650b7fca3212242938a7d9122c7c83a6025fa9111d` |
| `test/sanitizeArabic.test.ts` | 7272 | `a018e8a5d1621863086add23fefd30a1eea62674e0d16fccbc2acf4ea4f94b8a` |
| `test/shellGuard.test.ts` | 2554 | `43433de488ad0d9dccfc07f9a860288b88f02d67737293e8ebab5786282351d1` |
| `test/skillCatalog.test.ts` | 9051 | `ac93c08c7a44cb36cf4d46742c0f0b19362ea873447d52737ec8f840c36460c2` |
| `test/skillLibrary.test.ts` | 15737 | `6036d94c39d269b01aacd4678081c1fca443bff45c54a3a175cae8a1a6292efa` |
| `test/sse-gate.test.ts` | 6492 | `bb2de43f94bf47bcf3c592a81fd8e7b249d13a64e74d56b08943d34133683c01` |
| `test/subagentEnvelope.test.ts` | 3310 | `093de776a3e4e20441d56e1480551587bec6359fe0671ab63209bbb7bce13092` |
| `test/syllabusCheckpoint.test.ts` | 3302 | `ddb7c53e95ba20ea8a7c481790cfda1cc9e2ba223db9b3d7058286f195a97342` |
| `test/symbols.test.ts` | 3929 | `7fc1034d154ef986be98ddb509b3b716500642e9a5608049e1b938d39fc834ac` |
| `test/taskClass.test.ts` | 3609 | `39029dc4d076a9c565cc39a4035d0f9e579df09d59ceabdef96a8d60dd21ab40` |
| `test/toolArchive.test.ts` | 2218 | `f8c79a781811f6f7f0813168d34c2607a04747f7a737d0cb114c5e65ffe3842c` |
| `test/tools.test.ts` | 14028 | `0f37fb92c26d75dc3d6082957a033126ed404c3dfdab3555c66e444269dab8dd` |
| `test/turn.test.ts` | 6375 | `cade8b537d98f3dcfed0440dfabd0e48ec22c59d7884f9babea1f9aa8448abde` |
| `test/updateInstall.test.ts` | 10284 | `9480b92267265cf9470a39ec1ccdba9d3c5b10f666df5420f687401a08693d71` |
| `test/watchdog.test.ts` | 4197 | `cf522fe217f804c45fc55c1b405a1f7d4cda0d4f3134c7a3388202e9a3ae0b53` |
| `test/wiring.test.ts` | 10484 | `1ef55ceb4bfa56cf53dc5b91204c47f03f1f40b8a88ef3c086fcd871bceff642` |

## Footer

এই manifest-টা নিজে hash-এ ধরা নেই। ফুটারের root hash বদলালে
`npm run integrity` চালিয়ে regenerate করুন।
