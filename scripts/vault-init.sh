#! /bin/sh

for i in $(seq 1 30); do
	vault status >/dev/null 2>&1
	code=$?
	[ "$code" -ne 1 ] && break
	echo "Waiting for Vault . . ."
	if [ "$i" -eq 30 ] ; then
		echo "Vault unreachable" >&2
		exit 1
	fi
	sleep 1
done

vault operator init -status >/dev/null 2>&1
code=$?
if [ "$code" -eq 0 ]; then
	... Chek si file existe
fi

if [ "$code" -eq 1 ]; then
	init -key-shares=1 \
		 -key-treshold=1...
	grep && awk
	umask && copy in file
fi

while true; do
	check if seal
	sleep 10
done
