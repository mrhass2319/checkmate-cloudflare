import Typography from "@mui/material/Typography";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams, useSearchParams } from "react-router-dom";
import { BaseAuthPage } from "@/Components/design-elements";
import { Button } from "@/Components/inputs";
import { post } from "@/Utils/ApiClient";

type Result = { kind: "idle" | "working" | "done" | "invalid"; pageUrl?: string | null };

// Requires an explicit click so mail scanners that prefetch links cannot confirm or unsubscribe.
const StatusSubscription = () => {
	const { t } = useTranslation();
	const { action } = useParams<{ action: string }>();
	const [params] = useSearchParams();
	const token = params.get("token") ?? "";
	const confirm = action === "confirm";
	const [result, setResult] = useState<Result>({ kind: token ? "idle" : "invalid" });

	const submit = async () => {
		setResult({ kind: "working" });
		try {
			const response = await post<{ data?: { url?: string | null } }>(
				`/status-page-subscriptions/${confirm ? "confirm" : "unsubscribe"}`,
				{ token }
			);
			setResult({ kind: "done", pageUrl: response.data?.data?.url });
		} catch {
			setResult({ kind: "invalid" });
		}
	};

	const prefix = "pages.statusPages.subscription";
	const message =
		result.kind === "done"
			? t(`${prefix}.${confirm ? "confirmed" : "unsubscribed"}`)
			: result.kind === "invalid"
				? t(`${prefix}.invalid`)
				: t(`${prefix}.${confirm ? "confirmDescription" : "unsubscribeDescription"}`);

	return (
		<BaseAuthPage
			title={t(`${prefix}.${confirm ? "confirmTitle" : "unsubscribeTitle"}`)}
			subtitle=""
		>
			<Typography
				role={result.kind === "done" || result.kind === "invalid" ? "status" : undefined}
				color={result.kind === "invalid" ? "error" : "text.secondary"}
			>
				{message}
			</Typography>
			{(result.kind === "idle" || result.kind === "working") && (
				<Button
					variant="contained"
					color={confirm ? "primary" : "error"}
					loading={result.kind === "working"}
					onClick={submit}
				>
					{t(`${prefix}.${confirm ? "confirmButton" : "unsubscribeButton"}`)}
				</Button>
			)}
			{result.kind === "done" && result.pageUrl && (
				<Button
					variant="outlined"
					color="secondary"
					href={`/status/public/${encodeURIComponent(result.pageUrl)}`}
				>
					{t(`${prefix}.viewStatusPage`)}
				</Button>
			)}
		</BaseAuthPage>
	);
};

export default StatusSubscription;
