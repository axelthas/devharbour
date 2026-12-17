#!/bin/sh
# Build and run the bundled web app without network access or host mounts.
set -eu
image=${1:-devharbour/app-runner:template-v1}
script=$(cat <<'CONTAINER'
	test "$(id -u)" -ne 0
	test ! -e /var/run/docker.sock
	mkdir /tmp/app
	cp -R /opt/devharbour/template/. /tmp/app/
	cd /tmp/app
	export HOME=/tmp
	npm run check
	npm run build
	SOCKET_PATH=/tmp/app.sock node build &
	app=$!
	trap "kill $app 2>/dev/null || true" EXIT
	node --input-type=module <<"JS"
import { get } from "node:http";
import { setTimeout } from "node:timers/promises";

/** Fetch the template over its Unix socket and assert the expected response. */
async function fetchPage() {
	return new Promise((resolve, reject) => {
		get({ socketPath: "/tmp/app.sock", path: "/" }, async (response) => {
			try {
				let body = "";
				for await (const chunk of response) body += chunk;
				if (response.statusCode !== 200 || !body.includes("Your app is running")) {
					throw new Error("Unexpected template response");
				}
				resolve();
			} catch (error) {
				reject(error);
			}
		}).on("error", reject);
	});
}

for (let attempt = 0; ; attempt++) {
	try {
		await fetchPage();
		break;
	} catch (error) {
		if (attempt >= 40 || !["ENOENT", "ECONNREFUSED"].includes(error.code)) throw error;
		await setTimeout(100);
	}
}
console.log("Runner served the template over its Unix socket.");
JS
CONTAINER
)
id=$(docker create --network none --read-only --cap-drop ALL \
	--security-opt=no-new-privileges --tmpfs /tmp:exec,mode=1777 \
	--entrypoint /bin/sh "$image" -euc "$script")
trap 'docker rm -f "$id" >/dev/null 2>&1 || true' EXIT
docker start "$id" >/dev/null
status=$(docker wait "$id")
output=$(docker logs "$id" 2>&1)
printf '%s\n' "$output"
test "$status" = 0
printf '%s\n' "$output" | grep -q 'Runner served the template over its Unix socket.'
