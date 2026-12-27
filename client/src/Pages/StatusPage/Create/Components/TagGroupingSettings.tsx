import { useEffect, useMemo } from "react";
import { useController, useFormContext, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { ArrowDown, ArrowUp } from "lucide-react";

import { ColoredLabel } from "@/Components/design-elements";
import { Button, Checkbox } from "@/Components/inputs";
import { FormCheckboxField } from "@/Components/inputs/forms/FormCheckboxField";
import { FormSelectField } from "@/Components/inputs/forms/FormSelectField";
import { FormSwitchField } from "@/Components/inputs/forms/FormSwitchField";
import type { Monitor } from "@/Types/Monitor";
import type { StatusPageFormData } from "@/Validation/statusPage";
import type { Tag } from "@/Types/Tag";
import { LAYOUT } from "@/Utils/Theme/constants";

interface TagGroupingSettingsProps {
	monitors: Monitor[];
	tags: Tag[];
	ready: boolean;
}

export const TagGroupingSettings = ({ monitors, tags, ready }: TagGroupingSettingsProps) => {
	const theme = useTheme();
	const { t } = useTranslation();
	const { setValue } = useFormContext<StatusPageFormData>();
	const { field: enabledField } = useController<StatusPageFormData, "groupMonitorsByTag">({
		name: "groupMonitorsByTag",
	});
	const { field: orderField } = useController<StatusPageFormData, "tagGroupOrder">({
		name: "tagGroupOrder",
	});
	const { field: hiddenField } = useController<StatusPageFormData, "hiddenTagIds">({
		name: "hiddenTagIds",
	});
	const selectedMonitorIds: string[] = useWatch({ name: "monitors" }) ?? [];

	const selectedMonitors = useMemo(
		() =>
			selectedMonitorIds
				.map((id) => monitors.find((monitor) => monitor.id === id))
				.filter((monitor): monitor is Monitor => monitor !== undefined),
		[selectedMonitorIds, monitors]
	);
	const usedTags = useMemo(
		() => tags.filter((tag) => selectedMonitors.some((monitor) => monitor.tags.includes(tag.id))),
		[tags, selectedMonitors]
	);
	const usedTagIds = useMemo(() => new Set(usedTags.map((tag) => tag.id)), [usedTags]);
	const orderedTags = useMemo(() => {
		const byId = new Map(usedTags.map((tag) => [tag.id, tag]));
		const configured = (orderField.value ?? [])
			.map((id) => byId.get(id))
			.filter((tag): tag is Tag => tag !== undefined);
		const ordered = new Set(configured.map((tag) => tag.id));
		const remaining = usedTags
			.filter((tag) => !ordered.has(tag.id))
			.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
		return [...configured, ...remaining];
	}, [orderField.value, usedTags]);

	useEffect(() => {
		if (!ready) return;
		const nextOrder = (orderField.value ?? []).filter((id) => usedTagIds.has(id));
		const nextHidden = (hiddenField.value ?? []).filter((id) => usedTagIds.has(id));
		if (nextOrder.length !== (orderField.value ?? []).length) {
			setValue("tagGroupOrder", nextOrder, { shouldDirty: true });
		}
		if (nextHidden.length !== (hiddenField.value ?? []).length) {
			setValue("hiddenTagIds", nextHidden, { shouldDirty: true });
		}
	}, [hiddenField.value, orderField.value, ready, setValue, usedTagIds]);

	const moveTag = (index: number, destination: number) => {
		const ids = orderedTags.map((tag) => tag.id);
		const [moved] = ids.splice(index, 1);
		ids.splice(destination, 0, moved);
		orderField.onChange(ids);
	};

	return (
		<Stack spacing={theme.spacing(LAYOUT.MD)}>
			<FormSwitchField
				name="groupMonitorsByTag"
				labelPlacement="start"
				label={t("pages.statusPages.form.grouping.option.enabled.label")}
			/>
			{enabledField.value && (
				<>
					<Typography color="text.secondary">
						{t("pages.statusPages.form.grouping.option.enabled.helper")}
					</Typography>
					<Stack
						direction="row"
						gap={theme.spacing(LAYOUT.XS)}
						flexWrap="wrap"
					>
						<Button
							type="button"
							onClick={() => window.open("/tags", "_blank", "noopener,noreferrer")}
							variant="outlined"
						>
							{t("pages.statusPages.form.grouping.manageTags")}
						</Button>
						<Button
							type="button"
							onClick={() => window.open("/tags/create", "_blank", "noopener,noreferrer")}
							variant="outlined"
						>
							{t("pages.statusPages.form.grouping.createTag")}
						</Button>
					</Stack>
					<FormCheckboxField
						name="showMonitorsInAllTagGroups"
						label={t("pages.statusPages.form.grouping.option.showAll.label")}
					/>
					<FormSelectField
						name="untaggedGroupPosition"
						fieldLabel={t("pages.statusPages.form.grouping.option.untagged.label")}
						options={["last", "first", "hidden"].map((value) => ({
							value,
							label: t(`pages.statusPages.form.grouping.option.untagged.${value}`),
						}))}
					/>
					<Typography color="text.secondary">
						{t("pages.statusPages.form.grouping.visibilityHelper")}
					</Typography>
					{orderedTags.length === 0 ? (
						<Typography color="text.secondary">
							{t("pages.statusPages.form.grouping.noTags")}
						</Typography>
					) : (
						<Stack
							component="ol"
							spacing={theme.spacing(LAYOUT.XS)}
							sx={{ listStyle: "none", p: 0, m: 0 }}
						>
							{orderedTags.map((tag, index) => {
								const hidden = hiddenField.value?.includes(tag.id) ?? false;
								const count = selectedMonitors.filter((monitor) => monitor.tags.includes(tag.id)).length;
								return (
									<Stack
										component="li"
										key={tag.id}
										direction={{ xs: "column", sm: "row" }}
										alignItems={{ xs: "stretch", sm: "center" }}
										gap={theme.spacing(LAYOUT.XS)}
										padding={theme.spacing(LAYOUT.XS)}
										border={1}
										borderColor={theme.palette.divider}
										borderRadius={1}
									>
										<ColoredLabel
											text={tag.name}
											color={tag.color}
										/>
										<Typography
											color="text.secondary"
											flexGrow={1}
										>
											{t("pages.statusPages.form.grouping.assigned", { count })}
										</Typography>
										<Stack
											direction="row"
											alignItems="center"
											justifyContent="flex-end"
											flexWrap="wrap"
										>
											<FormControlLabel
												control={
													<Checkbox
														checked={!hidden}
														onChange={(event) => {
															const current = hiddenField.value ?? [];
															hiddenField.onChange(
																event.target.checked
																	? current.filter((id) => id !== tag.id)
																	: [...current, tag.id]
															);
														}}
														label={t("pages.statusPages.form.grouping.showSection", { name: tag.name })}
													/>
												}
												label={t("pages.statusPages.form.grouping.visible")}
											/>
											<IconButton
												aria-label={t("pages.statusPages.form.grouping.moveUp", { name: tag.name })}
												disabled={index === 0}
												onClick={() => moveTag(index, index - 1)}
												sx={{ minWidth: 44, minHeight: 44 }}
											>
												<ArrowUp size={18} />
											</IconButton>
											<IconButton
												aria-label={t("pages.statusPages.form.grouping.moveDown", { name: tag.name })}
												disabled={index === orderedTags.length - 1}
												onClick={() => moveTag(index, index + 1)}
												sx={{ minWidth: 44, minHeight: 44 }}
											>
												<ArrowDown size={18} />
											</IconButton>
										</Stack>
									</Stack>
								);
							})}
						</Stack>
					)}
				</>
			)}
		</Stack>
	);
};
