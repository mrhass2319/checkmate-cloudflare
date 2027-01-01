# Private monitoring node

The optional Node.js probe extends the Worker to private infrastructure and protocols that require arbitrary sockets or host access. Run it with Docker Compose or from a standalone Linux archive. It is not required for the admin panel, D1/R2, ordinary HTTP checks, incidents, or public status pages.

## What uses the probe

- Private ping and TCP targets, or ping without Globalping
- UDP game servers
- Native gRPC and raw DNS to a resolver IP
- Direct Docker socket access, Docker logs, and non-public Capture endpoints
- Custom proxies and inherited global proxy execution
- TLS-ignore behavior or RE2 expressions that exceed Worker limits
- Origin/private-network TLS certificate inspection and WHOIS fallback
- Private SMTP relays or legacy Nodemailer settings
- Private Capture hardware/container endpoints and privately routed compatible checks

For compatible monitors, **Run checks from** can select Cloudflare Worker or Private monitoring node. Heartbeats always use the Worker. Node-only capabilities automatically select the node. See [Feature parity](Feature-Parity.md) for the Worker alternatives.

You can register several nodes and assign each monitor to a specific node or the default node; see [Multiple nodes and monitor assignment](#multiple-nodes-and-monitor-assignment).

## Security model

Every operation except `/livez` requires an HMAC-SHA256 signature over the timestamp, nonce, and raw request body. The probe enforces a five-minute timestamp window and rejects reused nonces. Responses and operations are bounded.

`/livez` is deliberately unauthenticated and proves only process/Tunnel reachability. It does not prove that Worker-to-probe signatures or monitoring operations work.

Use one active probe instance per `PROBE_SECRET`; nonce replay state is process-local. Tunnel-hostname nodes require HTTPS; plain HTTP is accepted only for loopback local development and for Workers VPC origins, which travel inside the Tunnel.

## 1. Create a remotely managed Tunnel

In **Cloudflare Zero Trust → Networks → Tunnels**, create a remotely managed Tunnel and store its token securely. Add a public hostname on a Cloudflare-managed zone, for example:

```text
checkmate-probe.example.com
```

Set the hostname's service URL based on how you run the probe:

| Setup | Tunnel service URL |
| --- | --- |
| Compose | `http://probe:8080` (`probe` resolves on the private Compose network) |
| Standalone archive with `cloudflared` on the same host | `http://127.0.0.1:8080` |

These are local origins; with a public hostname the Worker uses the Tunnel's **HTTPS** hostname. With [Workers VPC](#option-b-workers-vpc-no-public-hostname) you can skip the public hostname. Do not add a browser-login policy to this machine-to-machine API. The probe already verifies signed requests. To require Cloudflare Access as an additional layer, create a self-hosted application for the probe hostname, create a service token in Zero Trust, and add a **Service Auth** policy that allows only that token. Enter the service token in the node settings in step 3. Keep the Access token separate from the Tunnel token (connector credential) and `PROBE_SECRET` (request-signing secret).

## 2. Start the probe and Tunnel

### Option A: Hardened Compose services

Install Docker with Compose support on an isolated private host. From the repository's `probe` directory:

```bash
cp private-node.env.example private-node.env
openssl rand -base64 48
chmod 600 private-node.env
```

Set `PROBE_SECRET` to the generated value and `TUNNEL_TOKEN` to the dashboard Tunnel token. Use an independent secret, never `JWT_SECRET` or `ENCRYPTION_KEY`.

```bash
docker compose --env-file private-node.env -f docker-compose.private-node.yml up -d --build
docker compose --env-file private-node.env -f docker-compose.private-node.yml ps
```

The Compose file publishes no probe port on the host. It uses a pinned `cloudflared` image tag, read-only filesystems, dropped capabilities, `no-new-privileges`, temporary filesystems, and PID/memory/CPU limits. The Tunnel starts only after the probe health check passes. Keep the host clock synchronized.

Docker image build/runtime is not exercised by the repository's Node-based CI workflow. Test the image and Compose stack on your target Docker version before production use.

### Option B: Standalone Linux archive

Choose the archive matching `uname -m` (`x86_64` or `aarch64`, named `arm64` in the archive) and the system libc (`ldd --version` distinguishes glibc and musl). The packaging smoke environments are Debian 12 (glibc) and Alpine 3.24 (musl). The archives bundle Node.js and the probe's production dependencies, including native add-ons; they are not statically linked. Install a matching libc plus the distro's C++ and atomic runtime libraries (`libstdc++6` and `libatomic1` on Debian; `libstdc++` and `libatomic` on Alpine). For ping monitors, also install `iputils` or the distro's `iputils-ping` package and permit unprivileged ICMP as needed. Do not run the probe as root just to enable ping.

Get the archive and its `.sha256` file through an authorized private channel. Set `archive` to the file you received, verify the checksum, and extract:

```bash
archive=checkmate-probe-3.13.1-linux-x86_64-glibc.tar.gz
sha256sum -c "$archive.sha256" &&
  tar -xzf "$archive" &&
  cd "${archive%.tar.gz}"
```

As a dedicated unprivileged account, store an independent random `PROBE_SECRET` of at least 32 characters in a mode-`0600` file such as `$HOME/.config/checkmate/probe.env`, using the format `PROBE_SECRET='your-generated-value'`. Keep the file outside the archive. Start the probe and check that it is listening on loopback:

```bash
(
  set -a
  . "$HOME/.config/checkmate/probe.env"
  set +a
  NODE_ENV=production HOST=127.0.0.1 PORT=8080 exec ./bin/node ./dist/index.js
)
# From another shell on the same host:
curl --fail http://127.0.0.1:8080/livez
```

Install `cloudflared` separately on the same host. Put only the remotely managed Tunnel token in a mode-`0600` file readable by the connector account. Start the connector (use a version that supports `--token-file`):

```bash
cloudflared tunnel --no-autoupdate run --token-file "$HOME/.config/checkmate/tunnel-token"
```

For ongoing operation, run both commands under the host's service manager (such as systemd or OpenRC) as unprivileged services with restart policies. Keep port 8080 bound to loopback; do not set up inbound port forwarding. Verify the Tunnel connector is healthy in Zero Trust before connecting the Worker.

## 3. Connect the Worker

Admins add nodes in **Settings → Private nodes**. Each node has a name, a connection type, an origin, and its own `PROBE_SECRET`. The secret and any Access credentials are encrypted in D1 with `ENCRYPTION_KEY` and are write-only: the UI and API never return them; leave a field blank when editing to keep the stored value. Use **Test** after adding a node: it sends a signed request, so it proves the secret and path, not just Tunnel reachability.

### Option A: Tunnel public hostname (HTTPS)

Choose **Tunnel HTTPS** and enter the Tunnel's HTTPS hostname, for example `https://checkmate-probe.example.com`. If you enabled the Access **Service Auth** policy, also enter the service token's Client ID and Client Secret. The Worker sends them only to an HTTPS origin and does not follow redirects. They do not replace the signing secret.

### Option B: Workers VPC (no public hostname)

[Workers VPC](https://developers.cloudflare.com/workers-vpc/) lets the Worker reach the node through the Tunnel without publishing a hostname, DNS record, or Access application. Workers VPC is in beta and free on all Workers plans, including Free, during the beta.

1. In the Tunnel, you need no public hostname. In **Workers VPC**, create a VPC service that points at the Tunnel and the probe's local origin, for example host `probe` or `localhost` on port `8080` over HTTP.
2. Bindings must be declared in the Worker configuration, which is a Cloudflare platform requirement. Set the private build variable `CHECKMATE_PROBE_VPC_SERVICES` to comma-separated `PROBE_VPC_<NAME>=<VPC service ID>` pairs, for example `PROBE_VPC_HOME=<uuid>,PROBE_VPC_LAB=<uuid>`. The configuration script adds them as `vpc_services` bindings without printing the IDs, and the public export removes them. Redeploy.
3. Add a node with **Workers VPC**, choose its binding, and enter the private origin the VPC service routes to, for example `http://localhost:8080`. Plain HTTP is allowed here because the traffic is carried inside the Tunnel; requests are still signed.

### Multiple nodes and monitor assignment

You can register up to 50 nodes, for example one per site or network. One node is the **default**. When you select **Private monitoring node** for a monitor, you can choose a specific node or **Default node**. Node-only monitor types select node execution automatically. Certificate and domain inspection use the monitor's node. Probe SMTP and the game list use the default node. A node cannot be deleted while monitors are assigned to it. Use a separate `PROBE_SECRET` for each node, and run one active probe instance per secret, because nonce replay state is process-local.

### Legacy Worker variables

Existing deployments that set `PROBE_URL`, `PROBE_SECRET`, and optionally `PROBE_ACCESS_CLIENT_ID`/`PROBE_ACCESS_CLIENT_SECRET` (as Worker variables/secrets or `CHECKMATE_PROBE_URL`) keep working. The node appears read-only as **Worker variables (legacy)** and remains the default until you choose another default. To migrate, add the same origin and secret as a node, make it the default, reassign monitors that explicitly use the legacy node, test, and then delete the variables:

```bash
npx wrangler secret delete PROBE_SECRET --config worker/wrangler.jsonc
```

Remove `PROBE_URL` (or `CHECKMATE_PROBE_URL`) from the configuration, and delete the Access secrets if they are set.

## 4. Restrict the node and its targets

- Give the node outbound Tunnel connectivity and access only to intended targets. It needs no inbound router forwarding or public IP.
- Block cloud metadata, control-plane, and other sensitive destinations at the network firewall.
- Run it in an isolated network or VM without cloud-instance credentials.
- Keep the host, Docker, Node dependencies, Tunnel, and probe updated.
- Do not expose Capture directly to the public internet; prefer an authenticated Capture HTTPS endpoint.
- Grant monitoring administration only to trusted operators who understand target-selection risk.

### Docker socket warning

Avoid mounting `/var/run/docker.sock` into a network-reachable probe. A read-only bind mount does **not** make the Docker API read-only. If socket monitoring is unavoidable, use a dedicated isolated probe behind a narrowly constrained Docker authorization proxy. For remote Docker daemons, use mTLS and never expose unencrypted TCP port 2375.

`NET_RAW` supports ping where required. Omit it if the host permits unprivileged ICMP through its ping-group policy.

## Standalone reverse-proxy alternative

Without Cloudflare Tunnel, run the probe behind your own TLS reverse proxy:

```bash
docker build -t checkmate-protocol-probe ./probe
docker run --read-only --cap-drop ALL --cap-add NET_RAW \
  --security-opt no-new-privileges --pids-limit 128 \
  --memory 512m --cpus 1 \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  -e PROBE_SECRET='use-an-independent-random-secret' \
  -p 127.0.0.1:8080:8080 checkmate-protocol-probe
```

Expose only the reverse proxy's HTTPS endpoint and apply the same isolation and request-authentication rules. Do not publish port 8080 directly.

## Local probe

Build and run against loopback:

```bash
npm --prefix probe run build
cd probe
PROBE_SECRET='an-independent-local-secret-at-least-32-characters' HOST=127.0.0.1 PORT=8080 npm start
```

Add to `worker/.dev.vars`:

```dotenv
PROBE_URL=http://127.0.0.1:8080
PROBE_SECRET=an-independent-local-secret-at-least-32-characters
```

## Build and verify Linux archives

From the repository root, use a trusted **local** Docker Buildx builder with `linux/amd64` and `linux/arm64` execution support (native or emulated). Do not use a remote builder with private source. The build downloads base images and locked dependencies but does not publish artifacts, deploy the Worker, or configure Cloudflare.

```bash
sh probe/release/build.sh               # all four architecture/libc combinations
sh probe/release/build.sh arm64 musl    # or build one combination
```

If the builder supports only its native architecture, run the two libc builds on a trusted Linux host for each architecture. Each archive is extracted and tested in a fresh matching Linux runtime stage with no external network; the smoke check asserts architecture/libc, starts the bundled executable as a non-root user, and exercises `/livez` and a signed HTTP monitor with RE2 regex matching. Build output goes to the Git-ignored `probe/dist/releases/` directory, with an individual SHA-256 checksum for each archive. Review the archives and make the matching source and notices available to recipients before distributing them privately.

## Verification scope

The integration suite exercises signed Worker-to-probe behavior and selected HTTP/execution-routing paths locally. It does not prove every external game, DNS, gRPC, WHOIS, certificate, SMTP, Capture, Docker, proxy, or notification provider against live infrastructure. Test each provider you intend to use in staging.
