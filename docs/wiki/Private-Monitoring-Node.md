# Private monitoring node

The optional Node.js/Docker probe extends the Worker to private infrastructure and protocols that require arbitrary sockets or host access. It is not required for the admin panel, D1/R2, ordinary HTTP checks, incidents, or public status pages.

## What uses the probe

- Ping and arbitrary TCP ports
- UDP game servers
- gRPC health checks
- Custom DNS
- Docker socket/Capture-backed container monitoring
- Custom proxies and inherited global proxy execution
- Regular-expression response matching via RE2 and TLS-ignore behavior
- TLS certificate expiry and WHOIS/domain expiry
- SMTP, including email invitations and password-recovery email
- Private Capture hardware/container endpoints and privately routed compatible checks

For compatible HTTP(S), WebSocket, Capture hardware, and PageSpeed monitors, **Run checks from** can select Cloudflare Worker or Private monitoring node. Heartbeats always use the Worker. Node-only capabilities automatically select the node.

The current Worker configuration has one `PROBE_URL`; it is not a pool of independently selectable probe servers.

## Security model

Every operation except `/livez` requires an HMAC-SHA256 signature over the timestamp, nonce, and raw request body. The probe enforces a five-minute timestamp window and rejects reused nonces. Responses and operations are bounded.

`/livez` is deliberately unauthenticated and proves only process/Tunnel reachability. It does not prove that Worker-to-probe signatures or monitoring operations work.

Use one active probe instance per `PROBE_SECRET`; nonce replay state is process-local. Production probe URLs require HTTPS. Plain HTTP is accepted only for loopback local development.

## 1. Create a remotely managed Tunnel

In **Cloudflare Zero Trust → Networks → Tunnels**, create a remotely managed Tunnel and store its token securely. Add a public hostname on a Cloudflare-managed zone, for example:

```text
checkmate-probe.example.com
```

Set its service URL to:

```text
http://probe:8080
```

`probe` resolves over the private Compose network; it is not a public DNS name. Do not put an interactive Cloudflare Access browser login in front of this machine-to-machine API. The probe performs its own authentication.

## 2. Start the hardened Compose services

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

## 3. Connect the Worker

Set the Tunnel's HTTPS origin in `worker/wrangler.jsonc` or the private `CHECKMATE_PROBE_URL` build variable:

```jsonc
"PROBE_URL": "https://checkmate-probe.example.com"
```

From the project root, set the same independent secret and deploy:

```bash
npx wrangler secret put PROBE_SECRET --config worker/wrangler.jsonc
npm run deploy
```

Create or edit a monitor and select **Private monitoring node**. Node-only monitor types select it automatically. Run a signed monitor check to verify the complete path; `/livez` alone is insufficient.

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

## Verification scope

The integration suite exercises signed Worker-to-probe behavior and selected HTTP/execution-routing paths locally. It does not prove every external game, DNS, gRPC, WHOIS, certificate, SMTP, Capture, Docker, proxy, or notification provider against live infrastructure. Test each provider you intend to use in staging.
