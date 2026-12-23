# Passport sidecar: existing HTTPS origin, independent service

Node.js 24 is required; there are no npm dependencies. Upload only
`src/passport.mjs` and `src/passport-run.mjs` to a **new app directory**.
Keep the existing phone Relay and its database unchanged.

## Panel settings

* Working directory: new app directory. Start expression: `node src/passport-run.mjs serve`.
* Use a dedicated unprivileged account and private state directory (0700 on Linux).
* Set `PASSPORT_DB=/var/lib/studyguard-passport/latest.sqlite` (absolute and dedicated).
* Set `PASSPORT_PORT=8788`. The application listens on **127.0.0.1 only**.
* Set `PASSPORT_TLS_KEY` and `PASSPORT_TLS_CERT` to absolute private paths. For the
  loopback hop use a certificate for `passport.internal` signed by a trusted
  private CA, with a protected private key. Provide that CA's public cert to the
  reverse proxy. Do not copy the external server's private key into the app.
* A host-mode panel must put the reverse proxy in the same network namespace as
  this loopback listener. If panel proxy and application are isolated containers,
  stop here; this entry does not expose the port on the container network.

Add this dedicated location to the **existing** HTTPS virtual host, keeping its other locations:

```nginx
location ^~ /v1/passport/ {
    access_log off;
    client_max_body_size 512;
    proxy_connect_timeout 3s;
    proxy_read_timeout 8s;
    proxy_pass https://127.0.0.1:8788;
    proxy_ssl_server_name on;
    proxy_ssl_name passport.internal;
    proxy_ssl_verify on;
    proxy_ssl_trusted_certificate /absolute/path/to/passport-ca.pem;
}
```

No access logging for this location or Authorization header capture in any layer.
Check the panel-generated proxy config before enabling. Do not expose :8788 to the internet.
Do not turn off certificate checks to make a smoke test pass.

## Private operator pairing

From the sidecar account's private shell, using the same `PASSPORT_DB`, run
`node src/passport-run.mjs provision /absolute/private/new-pair.json`.
It creates a new mode-0600 file; refuses to overwrite it; never prints keys.
The file contains `pairId`, `reader`, and `writer` with a 30-day lifetime.
Pass only the writer to Studio and only the reader to the Passport USB
configuration, using their private configuration paths. Never paste the file
in chat, use a token in CLI arguments/URL, or put the file in the source tree
or hosting panel logs. Remove the handoff file after transfer; restrict backups.
Consent is required before any real summary is sent. The app stores digests,
not bearer strings. Use a new pair to rotate both and revoke the old pair.

## Minimal rollout check

First locally and then through the configured HTTPS location, use a client
validating the relevant TLS certificate. A GET to
`/v1/passport/00000000000000000000000000000000/latest` without a token returns
401 with no summary. The old phone Relay's public GET `/healthz` should
continue working. For an end-to-end check, provision a temporary **synthetic**
pair, load its tokens from the protected file in a script (not arguments),
PUT a fixture and GET using the other token. Expect 200, and 401 for crossed
roles. Revoke that test pair. A fresh pair without a snapshot returns 404.
Summary freshness is 300 seconds; use a synchronized UTC clock. A stale or
same-second write does not replace newer data.

## Disable / roll back

Revoke a particular pair with `node src/passport-run.mjs revoke PAIR_ID`
(the pair ID is not a bearer credential); this invalidates both roles and
removes the latest snapshot. To disable all access, remove only the dedicated
proxy location, validate and reload proxy config, stop only the new app.
After any required retention decision, remove the dedicated sidecar state and
temporary transfer files. Leave legacy Relay routes, process and data untouched.
This does not erase backup copies managed outside the sidecar.
