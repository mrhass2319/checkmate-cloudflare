import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import IconButton from "@mui/material/IconButton";
import { Trash2 } from "lucide-react";
import { useTheme } from "@mui/material/styles";
import { useTranslation } from "react-i18next";
import { useWatch } from "react-hook-form";
import { useDelete, useGet } from "@/Hooks/UseApi";
import { FormSwitchField } from "@/Components/inputs/forms/FormSwitchField";
import { Icon } from "@/Components/design-elements";
import { LAYOUT } from "@/Utils/Theme/constants";
import type { StatusPageFormData } from "@/Validation/statusPage";

interface SubscriberList {
	total: number;
	confirmed: number;
	emailConfigured: boolean;
	subscribers: { id: string; email: string; confirmed: boolean; createdAt: string }[];
}

export const SubscriptionSettings = ({ statusPageId }: { statusPageId?: string }) => {
	const theme = useTheme();
	const { t } = useTranslation();
	const enabled = useWatch<StatusPageFormData, "subscriptionsEnabled">({
		name: "subscriptionsEnabled",
	});
	const { data, refetch } = useGet<SubscriberList>(
		statusPageId ? `/status-page/${statusPageId}/subscribers` : null
	);
	const { deleteFn, loading } = useDelete();

	const remove = async (subscriberId: string) => {
		if (await deleteFn(`/status-page/${statusPageId}/subscribers/${subscriberId}`))
			refetch();
	};

	return (
		<Stack spacing={theme.spacing(LAYOUT.MD)}>
			<FormSwitchField
				name="subscriptionsEnabled"
				label={t("pages.statusPages.form.subscriptions.option.enabled.label")}
			/>
			{enabled && data && !data.emailConfigured && (
				<Typography color={theme.palette.warning.main}>
					{t("pages.statusPages.form.subscriptions.emailNotConfigured")}
				</Typography>
			)}
			{!statusPageId && enabled && (
				<Typography color={theme.palette.text.secondary}>
					{t("pages.statusPages.form.subscriptions.saveFirst")}
				</Typography>
			)}
			{data && (
				<Stack spacing={theme.spacing(LAYOUT.XS)}>
					<Typography color={theme.palette.text.secondary}>
						{t("pages.statusPages.form.subscriptions.summary", {
							confirmed: data.confirmed,
							pending: data.total - data.confirmed,
						})}
					</Typography>
					{data.subscribers.length === 0 ? (
						<Typography color={theme.palette.text.secondary}>
							{t("pages.statusPages.form.subscriptions.empty")}
						</Typography>
					) : (
						<Stack
							component="ul"
							m={0}
							p={0}
							maxHeight={280}
							border={1}
							borderColor={theme.palette.divider}
							borderRadius={1}
							sx={{ listStyle: "none", overflowY: "auto" }}
						>
							{data.subscribers.map((subscriber) => (
								<Stack
									component="li"
									key={subscriber.id}
									direction="row"
									alignItems="center"
									justifyContent="space-between"
									gap={theme.spacing(LAYOUT.XS)}
									px={theme.spacing(LAYOUT.SM)}
									py={theme.spacing(LAYOUT.XXS)}
									sx={{
										"&:not(:last-of-type)": {
											borderBottom: 1,
											borderColor: theme.palette.divider,
										},
									}}
								>
									<Typography sx={{ overflowWrap: "anywhere" }}>
										{subscriber.email}
										{!subscriber.confirmed && (
											<Typography
												component="span"
												color={theme.palette.text.secondary}
											>
												{` · ${t("pages.statusPages.form.subscriptions.pending")}`}
											</Typography>
										)}
									</Typography>
									<IconButton
										size="small"
										disabled={loading}
										aria-label={t("pages.statusPages.form.subscriptions.remove", {
											email: subscriber.email,
										})}
										onClick={() => remove(subscriber.id)}
									>
										<Icon
											icon={Trash2}
											size={16}
										/>
									</IconButton>
								</Stack>
							))}
						</Stack>
					)}
				</Stack>
			)}
		</Stack>
	);
};
