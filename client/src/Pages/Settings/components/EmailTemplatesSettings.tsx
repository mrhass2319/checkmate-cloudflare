import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import MenuItem from "@mui/material/MenuItem";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import { useTheme, type Theme } from "@mui/material/styles";
import { useTranslation } from "react-i18next";
import { ConfigBox } from "@/Components/design-elements";
import { Button, FieldLabel, Select, TextField } from "@/Components/inputs";
import { useDelete, useGet, usePost, usePut, type ApiResponse } from "@/Hooks/UseApi";
import useDebounce from "@/Hooks/useDebounce";
import { post } from "@/Utils/ApiClient";
import { LAYOUT } from "@/Utils/Theme/constants";

const FIELDS = ["subject", "heading", "text", "footer"] as const;
type Field = (typeof FIELDS)[number];
type Copy = Record<Field, string>;
interface TemplateInfo {
	key: string;
	placeholders: string[];
	defaults: Copy;
	custom: Copy;
	logoUrl: string | null;
}
interface Rendered {
	subject: string;
	html: string;
	text: string;
}
const EMPTY: Copy = { subject: "", heading: "", text: "", footer: "" };
const LIMITS: Record<Field, number> = { subject: 200, heading: 200, text: 4000, footer: 1000 };
const PATH = "pages.settings.form.emailTemplates";
// Sandboxed srcdoc frames don't inherit the embedder's colour scheme, so force the email's dark rules.
const forceDark = (html: string) => html.replaceAll("@media (prefers-color-scheme:dark)", "@media all");

const previewStyles = (theme: Theme) => ({
	frame: {
		display: "block",
		width: "100%",
		height: "640px",
		border: `1px solid ${theme.palette.divider}`,
		borderRadius: `${theme.shape.borderRadius}px`,
		backgroundColor: "#F6F8F7",
	},
	plain: {
		m: 0,
		p: theme.spacing(LAYOUT.MD),
		maxHeight: "720px",
		overflow: "auto",
		whiteSpace: "pre-wrap",
		overflowWrap: "anywhere",
		fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
		fontSize: "13px",
		border: `1px solid ${theme.palette.divider}`,
		borderRadius: `${theme.shape.borderRadius}px`,
		backgroundColor: theme.palette.background.default,
	},
	logo: {
		display: "block",
		alignSelf: "flex-start",
		width: "auto",
		height: "32px",
		maxWidth: "200px",
		objectFit: "contain",
	},
});

export const EmailTemplatesSettings = ({ defaultRecipient }: { defaultRecipient?: string }) => {
	const theme = useTheme();
	const styles = previewStyles(theme);
	const { t } = useTranslation();
	const { data, refetch } = useGet<{ templates: TemplateInfo[] }>("/settings/email-templates");
	const [key, setKey] = useState("passwordReset");
	const template = data?.templates.find((item) => item.key === key);
	const [draft, setDraft] = useState<{ key: string; copy: Copy }>({ key, copy: EMPTY });
	const [recipient, setRecipient] = useState(defaultRecipient ?? "");
	const [view, setView] = useState<"light" | "dark" | "text">("light");
	const [preview, setPreview] = useState<Rendered | null>(null);
	const fileInput = useRef<HTMLInputElement>(null);
	const { put, loading: saving } = usePut();
	const { deleteFn, loading: deleting } = useDelete();
	const { post: sendTest, loading: sending } = usePost();
	const { put: uploadLogo, loading: uploading } = usePut();

	useEffect(() => {
		if (template) setDraft({ key: template.key, copy: { ...EMPTY, ...template.custom } });
	}, [template]);

	const debounced = useDebounce(draft, 400);
	useEffect(() => {
		if (debounced.key !== key) return;
		let cancelled = false;
		post<ApiResponse<Rendered>>(`/settings/email-templates/${key}/preview`, debounced.copy)
			.then((response) => {
				if (!cancelled) setPreview(response.data.data);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [key, debounced, template?.logoUrl]);

	const copy = draft.key === key ? draft.copy : EMPTY;
	const dirty = useMemo(
		() => Boolean(template) && FIELDS.some((field) => copy[field] !== (template?.custom[field] ?? "")),
		[copy, template]
	);
	const customised = Boolean(template && (template.logoUrl || FIELDS.some((field) => template.custom[field])));
	const update = (field: Field) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
		setDraft({ key, copy: { ...copy, [field]: event.target.value } });

	const save = async () => {
		if (await put(`/settings/email-templates/${key}`, copy)) await refetch();
	};
	const reset = async () => {
		if (await deleteFn(`/settings/email-templates/${key}`)) await refetch();
	};
	const removeLogo = async () => {
		if (await deleteFn(`/settings/email-templates/${key}/logo`)) await refetch();
	};
	const onLogo = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		const form = new FormData();
		form.set("logo", file);
		if (await uploadLogo(`/settings/email-templates/${key}/logo`, form)) await refetch();
	};

	// The settings page is one large form; keep Enter in these fields from submitting it.
	const blockSubmit = (event: KeyboardEvent) => {
		if (event.key === "Enter" && !(event.target instanceof HTMLTextAreaElement)) event.preventDefault();
	};

	if (!data) return null;
	const label = (templateKey: string) => t(`${PATH}.templates.${templateKey}`);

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
						<Select
							fieldLabel={t(`${PATH}.template`)}
							value={key}
							onChange={(event) => setKey(String(event.target.value))}
						>
							{data.templates.map((item) => (
								<MenuItem
									key={item.key}
									value={item.key}
								>
									{label(item.key)}
								</MenuItem>
							))}
						</Select>
						<Typography color={theme.palette.text.secondary}>
							{t(`${PATH}.help.${key.startsWith("subscriber") || key === "subscriptionConfirm" ? "subscriber" : "system"}`)}
						</Typography>
						{template && template.placeholders.length > 0 && (
							<Typography color={theme.palette.text.secondary}>
								{t(`${PATH}.placeholders`, {
									list: template.placeholders.map((name) => `{{${name}}}`).join(", "),
								})}
							</Typography>
						)}
					</Stack>
				}
				rightContent={
					<Stack spacing={theme.spacing(LAYOUT.MD)}>
						<Stack spacing={theme.spacing(LAYOUT.XS)}>
							<FieldLabel>{t(`${PATH}.logo.label`)}</FieldLabel>
							{template?.logoUrl && (
								<Box
									component="img"
									src={template.logoUrl}
									alt={t(`${PATH}.logo.alt`)}
									sx={styles.logo}
								/>
							)}
							<Typography color={theme.palette.text.secondary}>{t(`${PATH}.logo.help`)}</Typography>
							<Stack
								direction="row"
								gap={theme.spacing(LAYOUT.XS)}
							>
								<input
									ref={fileInput}
									type="file"
									accept="image/png,image/jpeg,image/gif"
									hidden
									onChange={onLogo}
								/>
								<Button
									variant="outlined"
									loading={uploading}
									onClick={() => fileInput.current?.click()}
								>
									{t(template?.logoUrl ? `${PATH}.logo.replace` : `${PATH}.logo.upload`)}
								</Button>
								{template?.logoUrl && (
									<Button
										variant="outlined"
										color="error"
										disabled={deleting}
										onClick={removeLogo}
									>
										{t(`${PATH}.logo.remove`)}
									</Button>
								)}
							</Stack>
						</Stack>
						{FIELDS.map((field) => (
							<TextField
								key={`${key}-${field}`}
								fieldLabel={t(`${PATH}.fields.${field}`)}
								value={copy[field]}
								onChange={update(field)}
								placeholder={template?.defaults[field]}
								multiline={field === "text" || field === "footer"}
								minRows={field === "text" ? 5 : field === "footer" ? 2 : undefined}
								slotProps={{ htmlInput: { maxLength: LIMITS[field] } }}
								helperText={field === "text" ? t(`${PATH}.textHelp`) : field === "subject" ? t(`${PATH}.blankHelp`) : undefined}
							/>
						))}
						<Stack
							direction="row"
							flexWrap="wrap"
							gap={theme.spacing(LAYOUT.XS)}
						>
							<Button
								variant="contained"
								loading={saving}
								disabled={!dirty}
								onClick={save}
							>
								{t(`${PATH}.save`)}
							</Button>
							<Button
								variant="outlined"
								color="error"
								disabled={!customised || deleting}
								onClick={reset}
							>
								{t(`${PATH}.reset`)}
							</Button>
						</Stack>
					</Stack>
				}
			/>
			<ConfigBox
				title={t(`${PATH}.preview.title`)}
				subtitle={t(`${PATH}.preview.description`)}
				leftContent={
					<Stack spacing={theme.spacing(LAYOUT.SM)}>
						<ToggleButtonGroup
							exclusive
							size="small"
							value={view}
							onChange={(_, value) => value && setView(value)}
							aria-label={t(`${PATH}.preview.mode`)}
						>
							<ToggleButton value="light">{t(`${PATH}.preview.light`)}</ToggleButton>
							<ToggleButton value="dark">{t(`${PATH}.preview.dark`)}</ToggleButton>
							<ToggleButton value="text">{t(`${PATH}.preview.text`)}</ToggleButton>
						</ToggleButtonGroup>
						<TextField
							fieldLabel={t(`${PATH}.test.recipient`)}
							type="email"
							value={recipient}
							onChange={(event) => setRecipient(event.target.value)}
						/>
						<Box>
							<Button
								variant="contained"
								loading={sending}
								disabled={!recipient.includes("@")}
								onClick={() => sendTest(`/settings/email-templates/${key}/test`, { to: recipient, ...copy })}
							>
								{t(`${PATH}.test.send`)}
							</Button>
						</Box>
						<Typography color={theme.palette.text.secondary}>{t(`${PATH}.test.help`)}</Typography>
					</Stack>
				}
				rightContent={
					<Stack spacing={theme.spacing(LAYOUT.XS)}>
						{preview && (
							<Typography overflow="hidden">
								<strong>{t(`${PATH}.fields.subject`)}:</strong> {preview.subject}
							</Typography>
						)}
						{preview && view !== "text" && (
							<Box
								component="iframe"
								title={t(`${PATH}.preview.frameTitle`, { name: label(key) })}
								sandbox=""
								srcDoc={view === "dark" ? forceDark(preview.html) : preview.html}
								sx={styles.frame}
							/>
						)}
						{preview && view === "text" && (
							<Box
								component="pre"
								sx={styles.plain}
							>
								{preview.text}
							</Box>
						)}
					</Stack>
				}
			/>
		</Stack>
	);
};
