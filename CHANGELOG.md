# Changelog

## [0.9.0](https://github.com/JSisques/nestjs-kit/compare/v0.8.0...v0.9.0) (2027-01-01)


### Features

* **clock:** add a module that provides the clock ([#126](https://github.com/JSisques/nestjs-kit/issues/126)) ([0e0813d](https://github.com/JSisques/nestjs-kit/commit/0e0813d005199d3e4a3500efb01292d510fa849d))

## [0.8.0](https://github.com/JSisques/nestjs-kit/compare/v0.7.0...v0.8.0) (2026-12-31)


### Features

* **mikro-orm:** export runMigrations and EntityNamingStrategy ([#123](https://github.com/JSisques/nestjs-kit/issues/123)) ([f4dd921](https://github.com/JSisques/nestjs-kit/commit/f4dd921bb4de01b75b09b5de2b67a3823a7f7f80))

## [0.7.0](https://github.com/JSisques/nestjs-kit/compare/v0.6.0...v0.7.0) (2026-12-30)


### ⚠ BREAKING CHANGES

* it needs `@jsisques/ddd-kit` 0.10.0. Update both together and follow the steps of its README. If you use an event store, build its events with `new OrderPlaced(stored, stored.data)`; the events stored before have their fields next to the envelope and no `data`, and the README has how to read both.

### Features

* follow the new events and IWriteRepository of ddd-kit 0.10 ([#121](https://github.com/JSisques/nestjs-kit/issues/121)) ([8890624](https://github.com/JSisques/nestjs-kit/commit/8890624c10dc5a24473d6bef779b27bf263fca2c))
* **grpc:** limit the open streams of each client with maxStreams ([#118](https://github.com/JSisques/nestjs-kit/issues/118)) ([5c6cb7e](https://github.com/JSisques/nestjs-kit/commit/5c6cb7efd265d5f7c7a39d7aa0eef9e4649f2f42))

## [0.6.0](https://github.com/JSisques/nestjs-kit/compare/v0.5.0...v0.6.0) (2026-12-30)


### Features

* **tracing:** continue the traces in the jobs ([#115](https://github.com/JSisques/nestjs-kit/issues/115)) ([d1fb25e](https://github.com/JSisques/nestjs-kit/commit/d1fb25e5cfb615a5a400d0f6c75e07dd0f7747b3))

## [0.5.0](https://github.com/JSisques/nestjs-kit/compare/v0.4.1...v0.5.0) (2026-12-30)


### Features

* **health:** add the health indicator of the database to the persistence modules ([#109](https://github.com/JSisques/nestjs-kit/issues/109)) ([36928d7](https://github.com/JSisques/nestjs-kit/commit/36928d7fbfc1ca4b8820c2a53e5d1c4f7ab448a0))
* **jobs:** run the jobs on PostgreSQL, or on a backend of the application ([#111](https://github.com/JSisques/nestjs-kit/issues/111)) ([3a57c5f](https://github.com/JSisques/nestjs-kit/commit/3a57c5f707691473f5579c80c460f8f204fa9c06))
* **jobs:** run, schedule and publish background jobs with BullMQ ([#106](https://github.com/JSisques/nestjs-kit/issues/106)) ([e98f9a4](https://github.com/JSisques/nestjs-kit/commit/e98f9a469f4e597b0407c36fa8a65719a2ad2f88))
* **messaging:** choose the technology with backend ([#110](https://github.com/JSisques/nestjs-kit/issues/110)) ([a608393](https://github.com/JSisques/nestjs-kit/commit/a6083937264a7144517c5f19ee322ee2e27886c8))


### Bug Fixes

* **tracing:** keep the private data of the queries out of the traces ([#104](https://github.com/JSisques/nestjs-kit/issues/104)) ([5357739](https://github.com/JSisques/nestjs-kit/commit/5357739668334bc3f02e0503aa8ec3484b02aa23))

## [0.4.1](https://github.com/JSisques/nestjs-kit/compare/v0.4.0...v0.4.1) (2026-12-27)


### Bug Fixes

* **graphql:** stop Apollo after the open tRPC subscriptions have ended ([#99](https://github.com/JSisques/nestjs-kit/issues/99)) ([660634e](https://github.com/JSisques/nestjs-kit/commit/660634edaef59e91b988543a921118b88bbd0c2a))

## [0.4.0](https://github.com/JSisques/nestjs-kit/compare/v0.3.0...v0.4.0) (2026-12-26)


### Features

* add a rate limit module ([#81](https://github.com/JSisques/nestjs-kit/issues/81)) ([ebd02a1](https://github.com/JSisques/nestjs-kit/commit/ebd02a161bab794263d25951ff22918e1e87bbdf))
* add a tRPC module ([#86](https://github.com/JSisques/nestjs-kit/issues/86)) ([d16b3a0](https://github.com/JSisques/nestjs-kit/commit/d16b3a0b6d3115f09926051fa4e7f75dca997cc6))
* check the permissions of mcp tools ([#78](https://github.com/JSisques/nestjs-kit/issues/78)) ([b1f50fe](https://github.com/JSisques/nestjs-kit/commit/b1f50fe991175c868c7108cc55d0cb6d19bc700a))
* **grpc:** authenticate, limit, measure and trace the calls ([#95](https://github.com/JSisques/nestjs-kit/issues/95)) ([4723ba2](https://github.com/JSisques/nestjs-kit/commit/4723ba2be8e168cc86f794a26862addeb1da47ac))
* **grpc:** serve gRPC with the context, errors and health of the kit ([#93](https://github.com/JSisques/nestjs-kit/issues/93)) ([3875bbb](https://github.com/JSisques/nestjs-kit/commit/3875bbb4959ab20d71c92518d6b80b3aa3a292a2))
* **mcp:** reject json-rpc batches ([#76](https://github.com/JSisques/nestjs-kit/issues/76)) ([548d422](https://github.com/JSisques/nestjs-kit/commit/548d422505b68620eb00e693fd2dc014e499f5dd))
* trace the buses and the messaging with OpenTelemetry ([#82](https://github.com/JSisques/nestjs-kit/issues/82)) ([65b51a2](https://github.com/JSisques/nestjs-kit/commit/65b51a28dd2ab633b61e4ef21feee67e1a92b76a))
* **trpc:** keep idle subscriptions open with a ping ([#89](https://github.com/JSisques/nestjs-kit/issues/89)) ([4384b9a](https://github.com/JSisques/nestjs-kit/commit/4384b9abf944328c00b1d51a60d623219f2262cd))


### Bug Fixes

* finish messaging jobs on an early shutdown and do not log expected tRPC errors ([#90](https://github.com/JSisques/nestjs-kit/issues/90)) ([f86d527](https://github.com/JSisques/nestjs-kit/commit/f86d527852d5df69dac9908dd1127047a40220fd))
* **messaging:** close when the worker has lost its blocking connection ([#94](https://github.com/JSisques/nestjs-kit/issues/94)) ([86167e6](https://github.com/JSisques/nestjs-kit/commit/86167e6e2aa3e9b88f1adc4bf3d7e33d09c45197))
* **messaging:** wait for the running handler when it closes during a TLS handshake ([#97](https://github.com/JSisques/nestjs-kit/issues/97)) ([aa30d7d](https://github.com/JSisques/nestjs-kit/commit/aa30d7d22115b000c1d956b50989e312baca655a))

## [0.3.0](https://github.com/JSisques/nestjs-kit/compare/v0.2.0...v0.3.0) (2026-12-25)


### Features

* support ddd-kit 0.7 ([#72](https://github.com/JSisques/nestjs-kit/issues/72)) ([f4a9333](https://github.com/JSisques/nestjs-kit/commit/f4a93333400ab6d4f9df071b872c403c1f7bc8cd))


### Bug Fixes

* answer 405 to put and patch on the mcp endpoint ([#70](https://github.com/JSisques/nestjs-kit/issues/70)) ([15ca163](https://github.com/JSisques/nestjs-kit/commit/15ca163b2807493513fe299e6eb6fee72bacbbbd))

## [0.2.0](https://github.com/JSisques/nestjs-kit/compare/v0.1.0...v0.2.0) (2026-12-24)


### Features

* add the auth module ([#51](https://github.com/JSisques/nestjs-kit/issues/51)) ([9762226](https://github.com/JSisques/nestjs-kit/commit/976222646fc2411375e5fd76074619e3fb291ac6))
* add the GraphQL module ([#50](https://github.com/JSisques/nestjs-kit/issues/50)) ([4f6d549](https://github.com/JSisques/nestjs-kit/commit/4f6d549bae1ff9884e2df475880e289773e5bb80))
* add the MCP module ([#31](https://github.com/JSisques/nestjs-kit/issues/31)) ([d08f979](https://github.com/JSisques/nestjs-kit/commit/d08f97935d2ec697642aa82d7d5fbba3df587588))
* add the messaging module ([#53](https://github.com/JSisques/nestjs-kit/issues/53)) ([7040ad3](https://github.com/JSisques/nestjs-kit/commit/7040ad3277e7e227902eec06315da391b0a3d288))
* add the metrics module ([#32](https://github.com/JSisques/nestjs-kit/issues/32)) ([2d39d98](https://github.com/JSisques/nestjs-kit/commit/2d39d98222dca862a8a450d9b47360dd29bb2c14))
* add the MikroORM event store ([#46](https://github.com/JSisques/nestjs-kit/issues/46)) ([3ffbce1](https://github.com/JSisques/nestjs-kit/commit/3ffbce1dd8056e48c80586d65d724f519712ace8))
* add the MikroORM outbox and inbox ([#28](https://github.com/JSisques/nestjs-kit/issues/28)) ([2f39ff0](https://github.com/JSisques/nestjs-kit/commit/2f39ff06238cf569e053f3201de26edebf988940))
* add the MikroORM repositories ([#27](https://github.com/JSisques/nestjs-kit/issues/27)) ([bea6d09](https://github.com/JSisques/nestjs-kit/commit/bea6d09667ec4367ed2f9ccce8f6aad0aafc381a))
* add the MikroORM unit of work ([#24](https://github.com/JSisques/nestjs-kit/issues/24)) ([24690a0](https://github.com/JSisques/nestjs-kit/commit/24690a0d5d95de794dc5fd69806df54f7d861f02))
* add the TypeORM event store ([#58](https://github.com/JSisques/nestjs-kit/issues/58)) ([b53da0e](https://github.com/JSisques/nestjs-kit/commit/b53da0e008524e91a40bcc0c25539f6d4dd8ab1c))
* add the TypeORM outbox, inbox and dead letter queue ([#57](https://github.com/JSisques/nestjs-kit/issues/57)) ([4bc9f7e](https://github.com/JSisques/nestjs-kit/commit/4bc9f7e514205e703eded7b5b4d6b9a7f7fc53ab))
* add the TypeORM repositories ([#56](https://github.com/JSisques/nestjs-kit/issues/56)) ([88a3d38](https://github.com/JSisques/nestjs-kit/commit/88a3d3898dafe96f13168ce0ab39217b835129ac))
* add the TypeORM unit of work ([#55](https://github.com/JSisques/nestjs-kit/issues/55)) ([8436940](https://github.com/JSisques/nestjs-kit/commit/8436940436c14eade575342173b523d6838f8385))
* authenticate GraphQL resolvers with the auth module ([#59](https://github.com/JSisques/nestjs-kit/issues/59)) ([c285564](https://github.com/JSisques/nestjs-kit/commit/c285564ef704dffb8657433b060587a040d28234))
* delete old processed messages from the MikroORM inbox ([#47](https://github.com/JSisques/nestjs-kit/issues/47)) ([0ebc68c](https://github.com/JSisques/nestjs-kit/commit/0ebc68c29c464d44fe4a7be16c36e29534feb3ee))
* record the metrics of HTTP requests ([#37](https://github.com/JSisques/nestjs-kit/issues/37)) ([5781d59](https://github.com/JSisques/nestjs-kit/commit/5781d59961974c6c9991cb5a761778cb76a27b9d))
* record the metrics of the process ([#38](https://github.com/JSisques/nestjs-kit/issues/38)) ([4edc8f0](https://github.com/JSisques/nestjs-kit/commit/4edc8f05993ec1d2bd5471bafada8f258f22ebf8))
* send the metrics to the readers of the application ([#39](https://github.com/JSisques/nestjs-kit/issues/39)) ([639f13d](https://github.com/JSisques/nestjs-kit/commit/639f13dd6459efa15e32b89adb64941ac21256af))
* set the user and tenant of a request after authentication ([#48](https://github.com/JSisques/nestjs-kit/issues/48)) ([6ac5fdf](https://github.com/JSisques/nestjs-kit/commit/6ac5fdf88245eeb80db65b1e8a672e3cc8af1d19))
* share the readiness check between overlapping probes ([#49](https://github.com/JSisques/nestjs-kit/issues/49)) ([3bb8f68](https://github.com/JSisques/nestjs-kit/commit/3bb8f68cca49e12f5262c2de6b530d907c7adf16))
* support ddd-kit 0.6 ([#65](https://github.com/JSisques/nestjs-kit/issues/65)) ([64f9ac6](https://github.com/JSisques/nestjs-kit/commit/64f9ac6d3e17fddd0e1714be2a330c8796f80961))


### Bug Fixes

* keep the code of every schema issue in http errors ([#67](https://github.com/JSisques/nestjs-kit/issues/67)) ([fb09b25](https://github.com/JSisques/nestjs-kit/commit/fb09b25bb0836d0139d511fe3f4327aad1d54775))
* leave the query string out of a logged request ([#45](https://github.com/JSisques/nestjs-kit/issues/45)) ([7ca03af](https://github.com/JSisques/nestjs-kit/commit/7ca03af911a2ab1266efdf806987f64f934cc291))
* reject parallel works inside a MikroORM transaction ([#54](https://github.com/JSisques/nestjs-kit/issues/54)) ([fdd64a2](https://github.com/JSisques/nestjs-kit/commit/fdd64a2cc5593e08d1c97ec43f7c34ff644b30ec))
* start ContextModule in an application without HTTP ([#42](https://github.com/JSisques/nestjs-kit/issues/42)) ([e5e4ac5](https://github.com/JSisques/nestjs-kit/commit/e5e4ac50cced5925841a9c763f451c2d3864fb5d))

## 0.1.0 (2026-12-23)


### Features

* add the context and logging modules ([#13](https://github.com/JSisques/nestjs-kit/issues/13)) ([295ad73](https://github.com/JSisques/nestjs-kit/commit/295ad73b026f9f803546e1cbf0f8953b3b78db48))
* add the CQRS module ([#16](https://github.com/JSisques/nestjs-kit/issues/16)) ([ea0e916](https://github.com/JSisques/nestjs-kit/commit/ea0e916515576cec6834d33345e55c0bbee767de))
* add the health module ([#18](https://github.com/JSisques/nestjs-kit/issues/18)) ([4e9913b](https://github.com/JSisques/nestjs-kit/commit/4e9913b6da1482859a90dbb164e96362218c4a5b))
* add the HTTP errors and validation module ([#17](https://github.com/JSisques/nestjs-kit/issues/17)) ([5533071](https://github.com/JSisques/nestjs-kit/commit/553307176bdd6920a4a106111cb10f89fc9a2eaf))


### Bug Fixes

* **logging:** write requests and responses without their credentials ([#15](https://github.com/JSisques/nestjs-kit/issues/15)) ([eee8314](https://github.com/JSisques/nestjs-kit/commit/eee8314416ea75c23467c184587983879a98ca6f))
