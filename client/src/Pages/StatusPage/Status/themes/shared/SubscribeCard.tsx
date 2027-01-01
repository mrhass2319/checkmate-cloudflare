import Box from "@mui/material/Box";
import type { SxProps, Theme } from "@mui/material/styles";
import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { post } from "@/Utils/ApiClient";
import { useStatusPageTheme } from "@/Pages/StatusPage/Status/themes/StatusPageThemeProvider";

// Pick the label colour with the better WCAG contrast against a hex brand colour.
const readableOn = (color: string) => {
	const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1];
	if (!hex) return "#fff";
	const [r, g, b] = [0, 2, 4].map((offset) => {
		const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
		return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	});
	const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	return 1.05 / (luminance + 0.05) >= (luminance + 0.05) / 0.05 ? "#fff" : "#101917";
};

const cardStyles = (tokens: ReturnType<typeof useStatusPageTheme>["tokens"]) => {
	const brand = tokens.brand ?? tokens.up;
	const brandSoft = tokens.brandSoft ?? tokens.upSoft;
	const control = {
		height: 42,
		boxSizing: "border-box",
		borderRadius: `min(${tokens.radius}, 10px)`,
		font: "inherit",
		fontSize: "0.95rem",
	} as const;
	return {
		card: {
			width: "100%",
			boxSizing: "border-box",
			border: `1px solid ${tokens.border}`,
			borderRadius: tokens.radius,
			backgroundColor: tokens.surface,
			backgroundImage: `linear-gradient(135deg, ${brandSoft} 0%, transparent 55%)`,
			color: tokens.text,
			fontFamily: tokens.fontFamily,
			mt: "24px",
			p: { xs: "20px", sm: "28px" },
			display: "grid",
			gap: "16px",
		},
		title: {
			m: 0,
			fontFamily: tokens.headingFontFamily ?? tokens.fontFamily,
			fontWeight: tokens.headingWeight ?? 650,
			letterSpacing: tokens.headingLetterSpacing,
			fontSize: "1.15rem",
			lineHeight: 1.3,
			color: tokens.text,
		},
		description: {
			m: 0,
			mt: "6px",
			color: tokens.textMuted,
			fontSize: "0.9rem",
			lineHeight: 1.5,
		},
		success: {
			borderRadius: tokens.radius,
			backgroundColor: tokens.upSoft,
			color: tokens.text,
			border: `1px solid ${tokens.up}`,
			p: "14px 16px",
			fontSize: "0.9rem",
			lineHeight: 1.5,
		},
		visuallyHidden: {
			position: "absolute",
			width: "1px",
			height: "1px",
			overflow: "hidden",
			clip: "rect(0 0 0 0)",
		},
		honeypot: { position: "absolute", left: "-10000px", width: "1px", height: "1px", overflow: "hidden", opacity: 0 },
		row: { display: "flex", gap: "8px", flexDirection: { xs: "column", sm: "row" } },
		input: {
			...control,
			flex: { xs: "0 0 auto", sm: "1 1 auto" },
			minWidth: 0,
			px: "14px",
			border: `1px solid ${tokens.border}`,
			backgroundColor: tokens.bg,
			color: tokens.text,
			outline: "none",
			"&::placeholder": { color: tokens.textMuted, opacity: 1 },
			"&:focus-visible": { borderColor: brand, boxShadow: `0 0 0 3px ${brandSoft}` },
		},
		button: {
			...control,
			px: "20px",
			border: 0,
			backgroundColor: brand,
			color: readableOn(brand),
			fontWeight: 600,
			cursor: "pointer",
			whiteSpace: "nowrap",
			transition: "background-color 120ms ease",
			"&:hover": { backgroundColor: tokens.brandStrong ?? tokens.upStrong },
			"&:focus-visible": { outline: `2px solid ${brand}`, outlineOffset: 2 },
			"&:disabled": { opacity: 0.7, cursor: "progress" },
		},
		note: (isError: boolean) => ({
			m: 0,
			mt: "8px",
			fontSize: "0.8rem",
			color: isError ? tokens.down : tokens.textMuted,
		}),
	} satisfies Record<string, SxProps<Theme> | ((isError: boolean) => SxProps<Theme>)>;
};

type State = { kind: "idle" | "sending" | "success" | "error"; message?: string };

export const SubscribeCard = ({ url }: { url: string }) => {
	const { t } = useTranslation();
	const { tokens } = useStatusPageTheme();
	const inputId = useId();
	const [email, setEmail] = useState("");
	const [website, setWebsite] = useState("");
	const [state, setState] = useState<State>({ kind: "idle" });
	const styles = cardStyles(tokens);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setState({ kind: "sending" });
		try {
			await post(`/status-page/${encodeURIComponent(url)}/subscribe`, { email, website });
			setState({ kind: "success" });
			setEmail("");
		} catch (error: any) {
			setState({
				kind: "error",
				message: error?.response?.data?.msg || t("pages.statusPages.subscribe.error"),
			});
		}
	};

	return (
		<Box
			component="section"
			aria-labelledby={`${inputId}-title`}
			className="status-subscribe"
			sx={styles.card}
		>
			<Box>
				<Box
					component="h2"
					id={`${inputId}-title`}
					sx={styles.title}
				>
					{t("pages.statusPages.subscribe.title")}
				</Box>
				<Box
					component="p"
					sx={styles.description}
				>
					{t("pages.statusPages.subscribe.description")}
				</Box>
			</Box>

			{state.kind === "success" ? (
				<Box
					role="status"
					sx={styles.success}
				>
					{t("pages.statusPages.subscribe.success")}
				</Box>
			) : (
				<Box
					component="form"
					onSubmit={submit}
				>
					<Box
						component="label"
						htmlFor={inputId}
						sx={styles.visuallyHidden}
					>
						{t("pages.statusPages.subscribe.emailLabel")}
					</Box>
					{/* Honeypot: hidden from people and assistive technology, often filled by bots. */}
					<Box
						aria-hidden="true"
						sx={styles.honeypot}
					>
						<input
							type="text"
							name="website"
							tabIndex={-1}
							autoComplete="off"
							value={website}
							onChange={(event) => setWebsite(event.target.value)}
						/>
					</Box>
					<Box sx={styles.row}>
						<Box
							component="input"
							id={inputId}
							type="email"
							required
							maxLength={254}
							autoComplete="email"
							inputMode="email"
							placeholder={t("pages.statusPages.subscribe.placeholder")}
							value={email}
							onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
								setEmail(event.target.value)
							}
							sx={styles.input}
						/>
						<Box
							component="button"
							type="submit"
							disabled={state.kind === "sending"}
							sx={styles.button}
						>
							{state.kind === "sending"
								? t("pages.statusPages.subscribe.sending")
								: t("pages.statusPages.subscribe.button")}
						</Box>
					</Box>
					<Box
						component="p"
						role={state.kind === "error" ? "alert" : undefined}
						sx={styles.note(state.kind === "error")}
					>
						{state.kind === "error"
							? state.message
							: t("pages.statusPages.subscribe.privacy")}
					</Box>
				</Box>
			)}
		</Box>
	);
};
