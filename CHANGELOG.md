# Changelog

## [0.5.0](https://github.com/Bekaboo/pi-vimify/compare/pi-vimify-v0.4.0...pi-vimify-v0.5.0) (2026-12-08)


### Features

* **config:** add `closeInsertAfter` action on `a` ([493ad04](https://github.com/Bekaboo/pi-vimify/commit/493ad0495826e13d647134827a36a6fb9f5b543e))

## [0.4.0](https://github.com/Bekaboo/pi-vimify/compare/pi-vimify-v0.3.0...pi-vimify-v0.4.0) (2026-12-07)


### Features

* **config:** add `interrupt` action and bind `ctrl+c` to it in normal mode ([303ee01](https://github.com/Bekaboo/pi-vimify/commit/303ee01c5849d5bf53cc648cc10adb9fcda46927))
* **prompt:** bind `ctrl+c` to `cancel` to leave insert mode ([7082763](https://github.com/Bekaboo/pi-vimify/commit/70827636f61dbe117f6cb53e9092e3f5c6259228))

## [0.3.0](https://github.com/Bekaboo/pi-vimify/compare/pi-vimify-v0.2.0...pi-vimify-v0.3.0) (2026-12-07)


### Features

* **config:** add `vimify.opts.autowrap` ([e44c020](https://github.com/Bekaboo/pi-vimify/commit/e44c02085e78421965a5a5b25f07b7661ddac4f2))
* **reflow:** make reflow markdown-aware ([993cfa9](https://github.com/Bekaboo/pi-vimify/commit/993cfa94b730021a5f51c528c87eb22b4b57de8f))

## [0.2.0](https://github.com/Bekaboo/pi-vimify/compare/pi-vimify-v0.1.0...pi-vimify-v0.2.0) (2026-12-06)


### ⚠ BREAKING CHANGES

* drop custom action and text object registration
* **config:** drop the `ctrl+q` and `q` default bindings
* **config:** nest key maps under `vimify.keys` by zone and mode

### Features

* **config:** add `vimify.textwidth` for `gq` and `gw` ([aa70acf](https://github.com/Bekaboo/pi-vimify/commit/aa70acfd7a83e2b43b71d5966e6e0a6aab0c74b0))
* **config:** drop the `ctrl+q` and `q` default bindings ([b786c68](https://github.com/Bekaboo/pi-vimify/commit/b786c68f6ac754b6bfebd2de60fe64cceed9b546))
* **config:** nest key maps under `vimify.keys` by zone and mode ([2a76bbe](https://github.com/Bekaboo/pi-vimify/commit/2a76bbee8a93c04493e931a0ff0b4541ba825702))
* **search:** add `g*` and `g#` for partial word search ([42d3c1a](https://github.com/Bekaboo/pi-vimify/commit/42d3c1a29feeac19de6a4a5e81b14501ea0eef50))


### Code Refactoring

* drop custom action and text object registration ([6a755bd](https://github.com/Bekaboo/pi-vimify/commit/6a755bde21af1935b29f0dbc133d48377ab692ae))
