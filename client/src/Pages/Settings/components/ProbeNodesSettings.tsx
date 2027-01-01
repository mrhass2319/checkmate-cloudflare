import { useState, type ChangeEvent, type KeyboardEvent } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import FormControlLabel from "@mui/material/FormControlLabel";
import MenuItem from "@mui/material/MenuItem";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useTheme, type Theme } from "@mui/material/styles";
import { useTranslation } from "react-i18next";
import { ConfigBox } from "@/Components/design-elements";
import { Button, Checkbox, Dialog, Select, TextField } from "@/Components/inputs";
import { useDelete, useGet, usePost, usePut } from "@/Hooks/UseApi";
import {
	PROBE_NODES_ENDPOINT,
	ProbeNodeTransports,
	type ProbeNode,
	type ProbeNodesResponse,
	type ProbeNodeTransport,
} from "@/Types/ProbeNode";
import { LAYOUT } from "@/Utils/Theme/constants";

const PATH = "pages.settings.form.probeNodes";
const NAME_MAX = 80;
const SECRET_MIN = 32;

interface Draft {
	id: string | null;
	name: string;
	transport: ProbeNodeTransport;
	url: string;
	vpcBinding: string;
	secret: string;
	accessClientId: string;
	accessClientSecret: string;
	clearAccess: boolean;
	isDefault: boolean;
	secretConfigured: boolean;
	accessConfigured: boolean;
}

type DraftErrors = Partial<Record<"name" | "url" | "vpcBinding" | "secret" | "access", string>>;

const emptyDraft = (transport: ProbeNodeTransport, isDefault: boolean): Draft => ({
	id: null,
	name: "",
	transport,
	url: "",
	vpcBinding: "",
	secret: "",
	accessClientId: "",
	accessClientSecret: "",
	clearAccess: false,
	isDefault,
	secretConfigured: false,
	accessConfigured: false,
});

const draftFromNode = (node: ProbeNode): Draft => ({
	id: node.id,
	name: node.name,
	transport: node.transport,
	url: node.url,
	vpcBinding: node.vpcBinding ?? "",
	secret: "",
	accessClientId: "",
	accessClientSecret: "",
	clearAccess: false,
	isDefault: node.isDefault,
	secretConfigured: node.secretConfigured,
	accessConfigured: node.accessConfigured,
});

// Accepts a bare origin (optionally with a trailing slash) using one of the allowed protocols.
const isOrigin = (value: string, protocols: string[]) => {
	try {
		const url = new URL(value);
		return (
			protocols.includes(url.protocol) &&
			url.pathname === "/" &&
			!url.search &&
			!url.hash &&
			!url.username &&
			!url.password &&
			!/^[a-z]+:\/\/[^/]+\/.+/i.test(value)
		);
	} catch {
		return false;
	}
};

const nodeStyles = (theme: Theme) => ({
	card: {
		border: `1px solid ${theme.palette.divider}`,
		borderRadius: `${theme.shape.borderRadius}px`,
		padding: theme.spacing(LAYOUT.SM),
	},
	address: {
		fontFamily: theme.typography.fontFamilyMonospace,
		overflowWrap: "anywhere",
	},
});

export const ProbeNodesSettings = () => {
	const theme = useTheme();
	const styles = nodeStyles(theme);
	const { t } = useTranslation();
	const { data, refetch } = useGet<ProbeNodesResponse>(PROBE_NODES_ENDPOINT);
	const { post: create, loading: creating } = usePost();
	const { put: update, loading: updating } = usePut();
	const { post: makeDefault, loading: settingDefault } = usePost();
	const { post: runTest } = usePost<Record<string, never>, { latencyMs: number }>();
	const { deleteFn, loading: deleting } = useDelete();

	const [draft, setDraft] = useState<Draft | null>(null);
	const [showErrors, setShowErrors] = useState(false);
	const [toDelete, setToDelete] = useState<ProbeNode | null>(null);
	const [testing, setTesting] = useState<string | null>(null);
	const [latency, setLatency] = useState<Record<string, number>>({});

	// The settings page is one large form; keep Enter in these fields from submitting it.
	const blockSubmit = (event: KeyboardEvent) => {
		if (event.key === "Enter" && !(event.target instanceof HTMLTextAreaElement)) event.preventDefault();
	};

	if (!data) return null;
	const { nodes, vpcBindings } = data;
	const hasVpc = vpcBindings.length > 0;
	const envNode = nodes.find((node) => node.id === "env" && node.readOnly);
	const isEdit = Boolean(draft?.id);

	const transportLabel = (transport: ProbeNodeTransport) => t(`${PATH}.transport.${transport}`);
	const address = (node: ProbeNode) =>
		node.transport === "vpc" && node.vpcBinding ? `${node.vpcBinding} → ${node.url}` : node.url;

	const validate = (value: Draft): DraftErrors => {
		const errors: DraftErrors = {};
		const name = value.name.trim();
		if (!name || name.length > NAME_MAX) errors.name = t(`${PATH}.errors.name`, { max: NAME_MAX });
		const url = value.url.trim();
		if (value.transport === "https") {
			if (!isOrigin(url, ["https:"])) errors.url = t(`${PATH}.errors.httpsUrl`);
			const id = value.accessClientId.trim();
			const secret = value.accessClientSecret.trim();
			const keepsStored = isEdit && value.accessConfigured;
			if (!value.clearAccess && !keepsStored && Boolean(id) !== Boolean(secret)) {
				errors.access = t(`${PATH}.errors.access`);
			}
		} else {
			if (!value.vpcBinding || !vpcBindings.includes(value.vpcBinding)) {
				errors.vpcBinding = t(`${PATH}.errors.vpcBinding`);
			}
			if (!isOrigin(url, ["http:", "https:"])) errors.url = t(`${PATH}.errors.vpcUrl`);
		}
		const secret = value.secret;
		const secretRequired = !isEdit || !value.secretConfigured;
		if ((secretRequired || secret) && secret.length < SECRET_MIN) {
			errors.secret = t(`${PATH}.errors.secret`, { min: SECRET_MIN });
		}
		return errors;
	};

	const errors = draft ? validate(draft) : {};
	const visibleErrors: DraftErrors = showErrors ? errors : {};

	const openCreate = () => {
		setShowErrors(false);
		setDraft(emptyDraft("https", nodes.length === 0));
	};
	const openEdit = (node: ProbeNode) => {
		setShowErrors(false);
		setDraft(draftFromNode(node));
	};
	const closeForm = () => {
		setDraft(null);
		setShowErrors(false);
	};
	const set =
		<K extends keyof Draft>(key: K) =>
		(value: Draft[K]) =>
			setDraft((current) => (current ? { ...current, [key]: value } : current));
	const onText =
		(key: "name" | "url" | "secret" | "accessClientId" | "accessClientSecret") =>
		(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
			set(key)(event.target.value);

	const save = async () => {
		if (!draft) return;
		setShowErrors(true);
		if (Object.keys(validate(draft)).length > 0) return;
		const body: Record<string, unknown> = {
			name: draft.name.trim(),
			transport: draft.transport,
			url: draft.url.trim().replace(/\/+$/, ""),
			secret: draft.secret,
		};
		// Only promote here; demoting happens by making another node the default.
		if (draft.isDefault) body.isDefault = true;
		if (draft.transport === "vpc") {
			body.vpcBinding = draft.vpcBinding;
		} else if (draft.clearAccess) {
			body.clearAccess = true;
		} else {
			body.accessClientId = draft.accessClientId.trim();
			body.accessClientSecret = draft.accessClientSecret.trim();
		}
		const result = draft.id
			? await update(`${PROBE_NODES_ENDPOINT}/${encodeURIComponent(draft.id)}`, body)
			: await create(PROBE_NODES_ENDPOINT, body);
		if (result) {
			closeForm();
			await refetch();
		}
	};

	const test = async (node: ProbeNode) => {
		setTesting(node.id);
		const result = await runTest(`${PROBE_NODES_ENDPOINT}/${encodeURIComponent(node.id)}/test`, {});
		setTesting(null);
		const latencyMs = result?.success === false ? undefined : result?.data?.latencyMs;
		setLatency((current) => {
			const next = { ...current };
			if (typeof latencyMs === "number") next[node.id] = latencyMs;
			else delete next[node.id];
			return next;
		});
	};

	const setDefault = async (node: ProbeNode) => {
		if (await makeDefault(`${PROBE_NODES_ENDPOINT}/${encodeURIComponent(node.id)}/default`, {})) {
			await refetch();
		}
	};

	const confirmDelete = async () => {
		if (!toDelete) return;
		const result = await deleteFn(`${PROBE_NODES_ENDPOINT}/${encodeURIComponent(toDelete.id)}`);
		setToDelete(null);
		if (result) await refetch();
	};

	return (
		<Stack
			spacing={theme.spacing(LAYOUT.MD)}
			onKeyDown={blockSubmit}
		>
			<Typography
				component="h2"
				variant="h2"
				pt={theme.spacing(LAYOUT.SM)}
			>
				{t(`${PATH}.heading`)}
			</Typography>
			<ConfigBox
				title={t(`${PATH}.title`)}
				subtitle={t(`${PATH}.description`)}
				leftContent={
					<Stack spacing={theme.spacing(LAYOUT.SM)}>
						<Typography color={theme.palette.text.secondary}>{t(`${PATH}.secretsNote`)}</Typography>
						<Typography color={theme.palette.text.secondary}>{t(`${PATH}.vpcNote`)}</Typography>
						<Box>
							<Button
								variant="contained"
								onClick={openCreate}
							>
								{t(`${PATH}.add`)}
							</Button>
						</Box>
					</Stack>
				}
				rightContent={
					<Stack spacing={theme.spacing(LAYOUT.SM)}>
						{envNode && <Alert severity="info">{t(`${PATH}.legacyNote`)}</Alert>}
						{nodes.length === 0 && (
							<Typography color={theme.palette.text.secondary}>{t(`${PATH}.empty`)}</Typography>
						)}
						{nodes.map((node) => (
							<Stack
								key={node.id}
								spacing={theme.spacing(LAYOUT.XS)}
								sx={styles.card}
							>
								<Stack
									direction="row"
									flexWrap="wrap"
									alignItems="center"
									gap={theme.spacing(LAYOUT.XS)}
								>
									<Typography fontWeight={600}>{node.name}</Typography>
									{node.isDefault && (
										<Chip
											size="small"
											color="primary"
											label={t(`${PATH}.defaultChip`)}
										/>
									)}
									{node.readOnly && (
										<Chip
											size="small"
											variant="outlined"
											label={t(`${PATH}.legacyChip`)}
										/>
									)}
								</Stack>
								<Typography color={theme.palette.text.secondary}>
									{transportLabel(node.transport)}
									{" · "}
									{t(`${PATH}.monitorCount`, { count: node.monitorCount })}
								</Typography>
								<Typography
									variant="body2"
									sx={styles.address}
								>
									{address(node)}
								</Typography>
								{latency[node.id] !== undefined && (
									<Typography
										variant="body2"
										color={theme.palette.success.main}
									>
										{t(`${PATH}.testOk`, { latency: latency[node.id] })}
									</Typography>
								)}
								<Stack
									direction="row"
									flexWrap="wrap"
									gap={theme.spacing(LAYOUT.XS)}
								>
									<Button
										variant="outlined"
										loading={testing === node.id}
										disabled={testing !== null && testing !== node.id}
										onClick={() => test(node)}
									>
										{t(`${PATH}.test`)}
									</Button>
									<Button
										variant="outlined"
										disabled={node.isDefault || settingDefault}
										onClick={() => setDefault(node)}
									>
										{t(`${PATH}.setDefault`)}
									</Button>
									<Button
										variant="outlined"
										disabled={node.readOnly}
										onClick={() => openEdit(node)}
									>
										{t(`${PATH}.edit`)}
									</Button>
									<Button
										variant="outlined"
										color="error"
										disabled={node.readOnly || deleting}
										onClick={() => setToDelete(node)}
									>
										{t(`${PATH}.delete`)}
									</Button>
								</Stack>
							</Stack>
						))}
					</Stack>
				}
			/>

			<Dialog
				open={draft !== null}
				title={t(isEdit ? `${PATH}.form.editTitle` : `${PATH}.form.addTitle`)}
				onCancel={closeForm}
				onConfirm={save}
				loading={creating || updating}
				confirmText={t(`${PATH}.form.save`)}
				maxWidth="sm"
				fullWidth
			>
				{draft && (
					<Stack
						spacing={theme.spacing(LAYOUT.SM)}
						onKeyDown={blockSubmit}
					>
						<TextField
							fieldLabel={t(`${PATH}.form.name`)}
							value={draft.name}
							onChange={onText("name")}
							slotProps={{ htmlInput: { maxLength: NAME_MAX } }}
							error={Boolean(visibleErrors.name)}
							helperText={visibleErrors.name}
						/>
						<Select
							fieldLabel={t(`${PATH}.form.transport`)}
							value={draft.transport}
							onChange={(event) => set("transport")(event.target.value as ProbeNodeTransport)}
							helperText={hasVpc ? undefined : t(`${PATH}.form.noVpcBindings`)}
						>
							{ProbeNodeTransports.map((transport) => (
								<MenuItem
									key={transport}
									value={transport}
									disabled={transport === "vpc" && !hasVpc}
								>
									{transportLabel(transport)}
								</MenuItem>
							))}
						</Select>
						{draft.transport === "vpc" && (
							<Select
								fieldLabel={t(`${PATH}.form.vpcBinding`)}
								placeholder={t(`${PATH}.form.vpcBindingPlaceholder`)}
								value={draft.vpcBinding}
								onChange={(event) => set("vpcBinding")(String(event.target.value))}
								error={Boolean(visibleErrors.vpcBinding)}
								helperText={visibleErrors.vpcBinding ?? (hasVpc ? undefined : t(`${PATH}.form.noVpcBindings`))}
							>
								{vpcBindings.map((binding) => (
									<MenuItem
										key={binding}
										value={binding}
									>
										{binding}
									</MenuItem>
								))}
							</Select>
						)}
						<TextField
							fieldLabel={t(draft.transport === "vpc" ? `${PATH}.form.vpcUrl` : `${PATH}.form.url`)}
							placeholder={draft.transport === "vpc" ? "http://localhost:8080" : "https://probe.example.com"}
							value={draft.url}
							onChange={onText("url")}
							error={Boolean(visibleErrors.url)}
							helperText={
								visibleErrors.url ??
								t(draft.transport === "vpc" ? `${PATH}.form.vpcUrlHelp` : `${PATH}.form.urlHelp`)
							}
						/>
						<TextField
							fieldLabel={t(`${PATH}.form.secret`)}
							type="password"
							autoComplete="new-password"
							value={draft.secret}
							onChange={onText("secret")}
							error={Boolean(visibleErrors.secret)}
							helperText={
								visibleErrors.secret ??
								(isEdit && draft.secretConfigured
									? t(`${PATH}.form.secretStored`)
									: t(`${PATH}.form.secretHelp`, { min: SECRET_MIN }))
							}
						/>
						{draft.transport === "https" && (
							<>
								<TextField
									fieldLabel={t(`${PATH}.form.accessClientId`)}
									value={draft.accessClientId}
									onChange={onText("accessClientId")}
									disabled={draft.clearAccess}
									error={Boolean(visibleErrors.access)}
									helperText={
										isEdit && draft.accessConfigured
											? t(`${PATH}.form.accessStored`)
											: t(`${PATH}.form.accessHelp`)
									}
								/>
								<TextField
									fieldLabel={t(`${PATH}.form.accessClientSecret`)}
									type="password"
									autoComplete="new-password"
									value={draft.accessClientSecret}
									onChange={onText("accessClientSecret")}
									disabled={draft.clearAccess}
									error={Boolean(visibleErrors.access)}
									helperText={visibleErrors.access}
								/>
								{isEdit && draft.accessConfigured && (
									<FormControlLabel
										label={t(`${PATH}.form.clearAccess`)}
										control={
											<Checkbox
												checked={draft.clearAccess}
												onChange={(event) => set("clearAccess")(event.target.checked)}
											/>
										}
									/>
								)}
							</>
						)}
						<FormControlLabel
							label={t(`${PATH}.form.isDefault`)}
							control={
								<Checkbox
									checked={draft.isDefault}
									disabled={nodes.some((node) => node.id === draft.id && node.isDefault)}
									onChange={(event) => set("isDefault")(event.target.checked)}
								/>
							}
						/>
					</Stack>
				)}
			</Dialog>

			<Dialog
				open={toDelete !== null}
				title={t(`${PATH}.deleteDialog.title`, { name: toDelete?.name ?? "" })}
				content={t(
					toDelete && toDelete.monitorCount > 0
						? `${PATH}.deleteDialog.inUse`
						: `${PATH}.deleteDialog.description`,
					{ count: toDelete?.monitorCount ?? 0 }
				)}
				onCancel={() => setToDelete(null)}
				onConfirm={confirmDelete}
				loading={deleting}
				confirmColor="error"
				confirmText={t(`${PATH}.delete`)}
			/>
		</Stack>
	);
};
