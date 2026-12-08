#!/bin/sh
# Editor stub for the PTY suite: append a marker so a test can prove the
# external-editor key round-trips through $VISUAL.
printf ' EDITED\n' >>"$1"
