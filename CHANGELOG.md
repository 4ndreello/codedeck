# Changelog

## [0.14.0](https://github.com/4ndreello/codedeck/compare/v0.13.0...v0.14.0) (2026-12-29)


### Features

* **web:** Search runs on the Runs page ([#200](https://github.com/4ndreello/codedeck/issues/200)) ([445c2f1](https://github.com/4ndreello/codedeck/commit/445c2f1861c3bce0b849cc0d9143c941b4127c1c))

## [0.13.0](https://github.com/4ndreello/codedeck/compare/v0.12.0...v0.13.0) (2026-12-29)


### Features

* **web:** Make Runs the console home and fold finished workers ([#218](https://github.com/4ndreello/codedeck/issues/218)) ([6a1938b](https://github.com/4ndreello/codedeck/commit/6a1938b2722084ae31995655944ded2a027eaea1))

## [0.12.0](https://github.com/4ndreello/codedeck/compare/v0.11.1...v0.12.0) (2026-12-28)


### Features

* **skills:** Add skill-first orchestration and /use-codedeck install ([#216](https://github.com/4ndreello/codedeck/issues/216)) ([1247a67](https://github.com/4ndreello/codedeck/commit/1247a67f61a11940254bf35c8667150ded253fed))

## [0.11.1](https://github.com/4ndreello/codedeck/compare/v0.11.0...v0.11.1) (2026-12-27)


### Bug Fixes

* **daemon:** Accept Windows paths for the web child entry ([#214](https://github.com/4ndreello/codedeck/issues/214)) ([5fd174e](https://github.com/4ndreello/codedeck/commit/5fd174ed5ce61ba9d75164b78975868a8460b33d))

## [0.11.0](https://github.com/4ndreello/codedeck/compare/v0.10.0...v0.11.0) (2026-12-26)


### Features

* **night:** Enforce the limits of a night and check them at the start ([#212](https://github.com/4ndreello/codedeck/issues/212)) ([4503f18](https://github.com/4ndreello/codedeck/commit/4503f18579fe9779fbf1bd5b4602eeedcbcdde1e))

## [0.10.0](https://github.com/4ndreello/codedeck/compare/v0.9.0...v0.10.0) (2026-12-26)


### Features

* **night:** Keep an orchestrator working until a given time ([#210](https://github.com/4ndreello/codedeck/issues/210)) ([816f901](https://github.com/4ndreello/codedeck/commit/816f9013f9d9caae3ca9afc2c0c431ac0396e069))

## [0.9.0](https://github.com/4ndreello/codedeck/compare/v0.8.1...v0.9.0) (2026-12-26)


### Features

* **daemon:** Wait out usage limits and resume by itself ([#208](https://github.com/4ndreello/codedeck/issues/208)) ([015db68](https://github.com/4ndreello/codedeck/commit/015db68816c8a7abff257621edba3172b8f3f00d))

## [0.8.1](https://github.com/4ndreello/codedeck/compare/v0.8.0...v0.8.1) (2026-12-24)


### Bug Fixes

* **windows:** Hide consoles, unlock folders and recover runs ([#206](https://github.com/4ndreello/codedeck/issues/206)) ([2cf3f03](https://github.com/4ndreello/codedeck/commit/2cf3f039a2e08dddca1f77f59e9fc0ead877bb13))

## [0.8.0](https://github.com/4ndreello/codedeck/compare/v0.7.4...v0.8.0) (2026-12-24)


### Features

* **board:** Add a project board with specs and an audit log ([#168](https://github.com/4ndreello/codedeck/issues/168)) ([8f83e2d](https://github.com/4ndreello/codedeck/commit/8f83e2d659b5019edb98cede66209642bfdcf612))
* **events:** Version the event and failure contract as v1 ([#175](https://github.com/4ndreello/codedeck/issues/175)) ([4448f1f](https://github.com/4ndreello/codedeck/commit/4448f1f27512ef5ef07e9f48a10966384400eb27))
* **models:** Keep model and effort separate on every harness ([#162](https://github.com/4ndreello/codedeck/issues/162)) ([5a0134c](https://github.com/4ndreello/codedeck/commit/5a0134c76de64f5bb0fee7ef8d97e4dfd8646b08))
* **setup:** Edit fallback effort on the Setup page ([#169](https://github.com/4ndreello/codedeck/issues/169)) ([ba1f791](https://github.com/4ndreello/codedeck/commit/ba1f7919a1956c48aa7f1229f2bf2363d403ef38))
* **tiers:** Fall back to the next harness tier on usage limit ([#166](https://github.com/4ndreello/codedeck/issues/166)) ([d38c9d4](https://github.com/4ndreello/codedeck/commit/d38c9d4242b8a2026f9d336b6b81e751189bcbe0))
* **usage:** Group usage by GitHub repo and move aliases to config ([#198](https://github.com/4ndreello/codedeck/issues/198)) ([9abf5ca](https://github.com/4ndreello/codedeck/commit/9abf5cab0258f3346a6e87ee4025c816537f5dc0))
* **web:** Add board, map and timeline views to sessions ([#164](https://github.com/4ndreello/codedeck/issues/164)) ([bf1dcf4](https://github.com/4ndreello/codedeck/commit/bf1dcf48429776cb83ddb3c681ca4dc0eb030f17))
* **web:** Fold Now and Runs sections and remember the choice ([#177](https://github.com/4ndreello/codedeck/issues/177)) ([c3426ed](https://github.com/4ndreello/codedeck/commit/c3426edde049ac455f361d38466dc7d40232c2cd))
* **web:** Fold Review files and remember the ones already read ([#179](https://github.com/4ndreello/codedeck/issues/179)) ([7f65027](https://github.com/4ndreello/codedeck/commit/7f650274b3ff4beb7aee0a374bc18a4451bd0f41))
* **web:** Move Usage and Board onto the console shell ([#172](https://github.com/4ndreello/codedeck/issues/172)) ([a77a3cd](https://github.com/4ndreello/codedeck/commit/a77a3cde7ce1fea9ec65e967a83dc19f061ee763))
* **web:** Page older runs with Show more ([#178](https://github.com/4ndreello/codedeck/issues/178)) ([2060109](https://github.com/4ndreello/codedeck/commit/206010965049de438b91e8c50736bfed4c45b697))
* **web:** Show harness quota in the sidebar ([#171](https://github.com/4ndreello/codedeck/issues/171)) ([be57b7b](https://github.com/4ndreello/codedeck/commit/be57b7bb1c11943ce60bb9a99f68bdc1c004ffc6))
* **web:** Show running agents in a live sessions page ([#163](https://github.com/4ndreello/codedeck/issues/163)) ([e586e9c](https://github.com/4ndreello/codedeck/commit/e586e9ceafc40a3ef90c12fffce3f84c479a5bab))


### Bug Fixes

* **cli:** Exit 3 on usage errors instead of 1 ([#187](https://github.com/4ndreello/codedeck/issues/187)) ([42d8f3c](https://github.com/4ndreello/codedeck/commit/42d8f3c5bf5a93c1a6931258a8699fb79876ec33))
* **cli:** Exit logs --follow with the outcome and show newest events ([#184](https://github.com/4ndreello/codedeck/issues/184)) ([7d5e9cc](https://github.com/4ndreello/codedeck/commit/7d5e9cce4cae77e5731435e5e1fc47d992bb825e))
* **config:** Load the legacy config and warn on an invalid file ([#186](https://github.com/4ndreello/codedeck/issues/186)) ([7718316](https://github.com/4ndreello/codedeck/commit/77183168a48c1e6ccf103f3c8b4a6a91ac53d043))
* **daemon:** Decode IPC sockets as a UTF-8 stream ([#181](https://github.com/4ndreello/codedeck/issues/181)) ([338397a](https://github.com/4ndreello/codedeck/commit/338397a6bc7425e809d09b9f13beb09a9d315b8d))
* **daemon:** Record and clear failures across send and create ([#185](https://github.com/4ndreello/codedeck/issues/185)) ([c4db389](https://github.com/4ndreello/codedeck/commit/c4db3899d9a33709b0816341a1593239191947aa))
* **drivers:** Run the detected omp binary and classify E2BIG ([#192](https://github.com/4ndreello/codedeck/issues/192)) ([c0b554d](https://github.com/4ndreello/codedeck/commit/c0b554d79bdb6647c2fa67e27f91f14c72dd2128))
* **drivers:** Split tailed log lines on bytes and drain without cutoff ([#183](https://github.com/4ndreello/codedeck/issues/183)) ([05efb98](https://github.com/4ndreello/codedeck/commit/05efb9862a54f6d6874f4fd9cfe3a0d67a3469ae))
* **git:** Bound session diffs in size and time instead of emptying ([#191](https://github.com/4ndreello/codedeck/issues/191)) ([c65e0be](https://github.com/4ndreello/codedeck/commit/c65e0bef5ca24bbe120a6e728873eeca2c323bcf))
* **open:** Redact typed input from the default pty trace ([#193](https://github.com/4ndreello/codedeck/issues/193)) ([1b02cc1](https://github.com/4ndreello/codedeck/commit/1b02cc1b8b435b1c941209a4c30722dd65b71d74))
* **usage:** Name worktree sessions after their repository ([#190](https://github.com/4ndreello/codedeck/issues/190)) ([8824dd0](https://github.com/4ndreello/codedeck/commit/8824dd0ae3706df181f03e10be4f680d650c4314))
* **usage:** Price current harness models and polish the usage page ([#167](https://github.com/4ndreello/codedeck/issues/167)) ([a0a579e](https://github.com/4ndreello/codedeck/commit/a0a579e34eb41f87f82a3aeb7c0cd9c2c222d247))
* **web:** Gate page methods and harden console response headers ([#188](https://github.com/4ndreello/codedeck/issues/188)) ([8794ff4](https://github.com/4ndreello/codedeck/commit/8794ff4e3490a6de9b051278679881bf9448b86f))
* **web:** Let Usage fill the width and pair its breakdowns ([#176](https://github.com/4ndreello/codedeck/issues/176)) ([613fcd5](https://github.com/4ndreello/codedeck/commit/613fcd55a59a3f457a12adac8740cde388284b56))
* **web:** Make the console usable on a phone ([#180](https://github.com/4ndreello/codedeck/issues/180)) ([483b7ca](https://github.com/4ndreello/codedeck/commit/483b7ca3c8019dc639f2554bb668f96eeb2d85e0))
* **windows:** Save config, spawn open harnesses and guard PID reuse ([#159](https://github.com/4ndreello/codedeck/issues/159)) ([30ec1d4](https://github.com/4ndreello/codedeck/commit/30ec1d45347fcb7738b58e7fcbfdcd4e226ce9ac))


### Performance Improvements

* **cli:** Load command bodies on demand to cut startup time ([#195](https://github.com/4ndreello/codedeck/issues/195)) ([cfbe19c](https://github.com/4ndreello/codedeck/commit/cfbe19cf6cd769c5b4371f12973d1bde2edd7114))
* **daemon:** Release finished runtimes and consumed events ([#196](https://github.com/4ndreello/codedeck/issues/196)) ([b93a1f9](https://github.com/4ndreello/codedeck/commit/b93a1f9e46f7e448123e2f63bda48ab312c7224a))
* **models:** Speed up catalog refresh and keep partial results ([#165](https://github.com/4ndreello/codedeck/issues/165)) ([77e2e66](https://github.com/4ndreello/codedeck/commit/77e2e667bc2d219331f322f8caf8107447804b19))
* **store:** Index events by session, type and sequence ([#182](https://github.com/4ndreello/codedeck/issues/182)) ([fe330d8](https://github.com/4ndreello/codedeck/commit/fe330d8330aaf1d5b9645cbf06a181b7187e70ab))
* **web:** Share the Now snapshot and poll without overlap ([#189](https://github.com/4ndreello/codedeck/issues/189)) ([e9fe371](https://github.com/4ndreello/codedeck/commit/e9fe3718fd9e5f52b5275c4450258b6493ab7ec2))
