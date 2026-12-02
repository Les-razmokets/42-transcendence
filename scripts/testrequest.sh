#! /bin/sh

for i in $(seq 1 50); do
	curl -sk -o /dev/null https://localhost:8443/api/users/me;
	sleep 1
done
