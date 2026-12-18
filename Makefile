UUID = temperatures@quick-settings.local
BUNDLE = $(UUID).shell-extension.zip

.PHONY: pack install uninstall enable disable test clean

pack:
	gnome-extensions pack --force \
		--extra-source=config.js \
		--extra-source=sensors.js \
		--extra-source=icons \
		.

install: pack
	gnome-extensions install --force $(BUNDLE)

uninstall:
	gnome-extensions uninstall $(UUID)

enable:
	gnome-extensions enable $(UUID)

disable:
	gnome-extensions disable $(UUID)

test:
	gjs -m test-sensors.js

clean:
	rm -f $(BUNDLE)
