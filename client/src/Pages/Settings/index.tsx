import {
	BasePage,
	ConfigBox,
	TextLink,
	Tabs,
	Tab,
} from "@/Components/design-elements";
import { Autocomplete, Select, Dialog } from "@/Components/inputs";
import { logger } from "@/Utils/logger";
import { LAYOUT } from "@/Utils/Theme/constants";
import {
	Stack,
	useTheme,
	MenuItem,
	Link,
	Alert,
	type SelectChangeEvent,
} from "@mui/material";
import { useEffect, useMemo } from "react";
import { FormProvider, useForm, type FieldPath } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslation } from "react-i18next";
import { useSelector, useDispatch } from "react-redux";
import DummyChart from "@/Pages/Settings/DummyChart";
import { HeartbeatKeyBox } from "@/Pages/Settings/components/HeartbeatKeyBox";
import { EmailTemplatesSettings } from "@/Pages/Settings/components/EmailTemplatesSettings";
import { ProbeNodesSettings } from "@/Pages/Settings/components/ProbeNodesSettings";
import { useGet, usePatch, usePost, useLazyGet } from "@/Hooks/UseApi";
import { useToast } from "@/Hooks/UseToast";
import { useSettingsForm } from "@/Hooks/useSettingsForm";
import { useIsAdmin } from "@/Hooks/useIsAdmin.js";
import type { SettingsFormData, SettingsFormInput } from "@/Validation/settings";
import { useState } from "react";
import { Button, FieldLabel } from "@/Components/inputs";
import { languageNames } from "@/Components/inputs/LanguageSelector";
import { Box, Typography } from "@mui/material";
import { useDelete } from "@/Hooks/UseApi";

import {
	setTimezone,
	setTimeFormat,
	setMode,
	setLanguage,
	setChartType,
	type ThemeMode,
	type ChartType,
} from "@/Features/UI/uiSlice.js";
import { timezoneOptions } from "@/Utils/timezoneOptions";
import type { TimezoneOption } from "@/Utils/timezoneOptions";
import type { RootState } from "@/Types/state";
import { CHECK_TTL_SENTINEL } from "@/Types/Check";
import { EGRESS_TARGETS_MAX } from "@/Validation/settings";
import { FormTextField } from "@/Components/inputs/forms/FormTextField";
import { FormSliderField } from "@/Components/inputs/forms/FormSliderField";
import { FormSwitchField } from "@/Components/inputs/forms/FormSwitchField";
import { FormNumberField } from "@/Components/inputs/forms/FormNumberField";
import { FormSelectField } from "@/Components/inputs/forms/FormSelectField";
import type { ProxyResponse } from "@/Types/Proxy";
import type { AppSettingsResponse } from "@/Types/Settings";
import { useSearchParams } from "react-router-dom";
import { mutate } from "swr";
import { SYSTEM_TIMEZONE, TIME_FORMATS, type TimeFormat } from "@/Utils/TimeUtils";

const SETTINGS_TABS = [
	{ key: "general", labelKey: "pages.settings.tabs.general" },
	{ key: "monitoring", labelKey: "pages.settings.tabs.monitoring", adminOnly: true },
	{ key: "email", labelKey: "pages.settings.tabs.email", adminOnly: true },
	{ key: "integrations", labelKey: "pages.settings.tabs.integrations", adminOnly: true },
	{ key: "data", labelKey: "pages.settings.tabs.data", adminOnly: true },
	{ key: "nodes", labelKey: "pages.settings.tabs.nodes", adminOnly: true },
] as const;

const EMAIL_PRESETS = [
	{ label: "Google / Gmail (TLS)", host: "smtp.gmail.com", port: 465, secure: true },
	{ label: "Google / Gmail (STARTTLS)", host: "smtp.gmail.com", port: 587, secure: false },
	{ label: "iCloud Mail", host: "smtp.mail.me.com", port: 587, secure: false },
	{ label: "Outlook.com (OAuth2)", host: "smtp-mail.outlook.com", port: 587, secure: false, oauth: true },
	{ label: "Microsoft 365 (OAuth2)", host: "smtp.office365.com", port: 587, secure: false, oauth: true },
	{ label: "Yahoo Mail", host: "smtp.mail.yahoo.com", port: 465, secure: true },
	{ label: "Fastmail", host: "smtp.fastmail.com", port: 465, secure: true },
] as const;

const EMAIL_PATH = "pages.settings.form.email" as const;

function emailCredentialScope(values: SettingsFormInput) {
	const mode = values.systemEmailTransport;
	if (mode === "resend") return mode;
	return JSON.stringify([
		mode, values.systemEmailHost?.toLowerCase() || "", values.systemEmailPort || (values.systemEmailSecure ? 465 : 587),
		values.systemEmailSecure, values.systemEmailAuth, values.systemEmailUser || values.systemEmailAddress,
		...(mode === "probe" ? [values.systemEmailIgnoreTLS, values.systemEmailRequireTLS, values.systemEmailRejectUnauthorized, values.systemEmailTLSServername || ""] : []),
	]);
}

type SettingsTabKey = (typeof SETTINGS_TABS)[number]["key"];

const FIELD_TAB: Record<string, SettingsTabKey> = {
	checkTTL: "monitoring",
	globalThresholds: "monitoring",
	egressCheckEnabled: "monitoring",
	egressCheckTargets: "monitoring",
	pagespeedApiKey: "integrations",
	globalProxyEnabled: "integrations",
	globalProxyId: "integrations",
	showURL: "general",
};

const tabForField = (field: string): SettingsTabKey =>
	field.startsWith("systemEmail")
		? "email"
		: (FIELD_TAB[field.split(".")[0]] ?? "general");

const FIELD_LABEL_KEY: Record<string, string> = {
	checkTTL: "pages.settings.form.retention.option.days.label",
	"globalThresholds.cpu": "pages.settings.form.thresholds.option.cpu.label",
	"globalThresholds.memory": "pages.settings.form.thresholds.option.memory.label",
	"globalThresholds.disk": "pages.settings.form.thresholds.option.disk.label",
	"globalThresholds.temperature":
		"pages.settings.form.thresholds.option.temperature.label",
	pagespeedApiKey: "pages.settings.form.pagespeed.option.apiKey.label",
	globalProxyEnabled: "pages.settings.form.globalProxy.option.enabled.label",
	egressCheckEnabled: "pages.settings.form.egress.option.enabled.label",
	egressCheckTargets: "pages.settings.form.egress.option.targets.label",
	showURL: "pages.settings.form.url.option.showURL.label",
	systemEmailHost: "pages.settings.form.email.option.host.label",
	systemEmailPort: "pages.settings.form.email.option.port.label",
	systemEmailAddress: "pages.settings.form.email.option.address.label",
	systemEmailDisplayName: "pages.settings.form.email.option.displayName.label",
	systemEmailUser: "pages.settings.form.email.option.user.label",
	systemEmailPassword: "pages.settings.form.email.option.password.label",
	systemEmailTLSServername: "pages.settings.form.email.option.tlsServername.label",
	systemEmailConnectionHost: "pages.settings.form.email.option.connectionHost.label",
	systemEmailSecure: "pages.settings.form.email.option.secure.label",
	systemEmailPool: "pages.settings.form.email.option.pool.label",
	systemEmailIgnoreTLS: "pages.settings.form.email.option.ignoreTLS.label",
	systemEmailRequireTLS: "pages.settings.form.email.option.requireTLS.label",
	systemEmailRejectUnauthorized:
		"pages.settings.form.email.option.rejectUnauthorized.label",
};

type FieldErrorLeaf = { path: string; message?: string };

const flattenFieldErrors = (errors: unknown, prefix = ""): FieldErrorLeaf[] => {
	if (typeof errors !== "object" || errors === null) {
		return [];
	}
	return Object.entries(errors).flatMap(([key, value]) => {
		if (key === "ref") {
			return [];
		}
		const path = prefix ? `${prefix}.${key}` : key;
		if (typeof value !== "object" || value === null) {
			return [];
		}
		const message = (value as { message?: unknown }).message;
		if (typeof message === "string") {
			return [{ path, message }];
		}
		const nested = flattenFieldErrors(value, path);
		return nested.length > 0 ? nested : [{ path }];
	});
};

export const SettingsPage = () => {
	const theme = useTheme();
	const { t, i18n } = useTranslation();
	const dispatch = useDispatch();
	const isAdmin = useIsAdmin();
	const { toastError } = useToast();
	const [searchParams, setSearchParams] = useSearchParams();

	const visibleTabs = useMemo(
		() => SETTINGS_TABS.filter((tab) => !("adminOnly" in tab) || isAdmin),
		[isAdmin]
	);

	const requestedTab = searchParams.get("tab");
	const firstVisibleTab: SettingsTabKey = visibleTabs[0]?.key ?? SETTINGS_TABS[0].key;
	const activeTab: SettingsTabKey =
		visibleTabs.find((tab) => tab.key === requestedTab)?.key ?? firstVisibleTab;

	const handleTabChange = (tab: SettingsTabKey) => {
		const updated = new URLSearchParams(searchParams);
		if (tab === firstVisibleTab) {
			updated.delete("tab");
		} else {
			updated.set("tab", tab);
		}
		setSearchParams(updated, { replace: true });
	};

	// Drop a "tab" param that does not resolve to a rendered tab, or that names
	// the first tab, which is addressed with no param at all.
	useEffect(() => {
		if (requestedTab === null) {
			return;
		}
		if (requestedTab === activeTab && activeTab !== firstVisibleTab) {
			return;
		}
		const updated = new URLSearchParams(searchParams);
		updated.delete("tab");
		setSearchParams(updated, { replace: true });
	}, [requestedTab, activeTab, firstVisibleTab, searchParams, setSearchParams]);

	// Local state for demo monitors dialog
	const [isDemoMonitorsDialogOpen, setIsDemoMonitorsDialogOpen] = useState(false);
	const { post: postDemoMonitors, loading: isPostingDemoMonitors } = usePost();
	const { deleteFn: deleteAllMonitors, loading: isDeletingAllMonitors } = useDelete();
	// Import monitors functionality
	const { post: importMonitors, loading: isImportingMonitors } = usePost();

	// Fetch settings data from API
	const { data: fetchedSettings } = useGet<AppSettingsResponse>("/settings");
	// Get proxies
	const { data: proxies } = useGet<ProxyResponse[]>("/proxies");
	const proxyOptions = useMemo(
		() =>
			(proxies ?? []).map((proxy) => ({
				value: proxy.id,
				label: `${proxy.name} (${proxy.host}:${proxy.port})`,
			})),
		[proxies]
	);

	// Form submission
	const { patch, loading: isSaving } = usePatch<SettingsFormData, AppSettingsResponse>();

	// Local state for API key reset
	const [isApiKeySet, setIsApiKeySet] = useState(
		fetchedSettings?.pagespeedKeySet ?? false
	);
	const [apiKeyHasBeenReset, setApiKeyHasBeenReset] = useState(false);
	// Local state for email password reset
	const [isEmailPasswordSet, setIsEmailPasswordSet] = useState(
		fetchedSettings?.emailPasswordSet ?? false
	);
	const [emailPasswordHasBeenReset, setEmailPasswordHasBeenReset] = useState(false);
	// Test email functionality
	const { post: sendTestEmail, loading: isSendingTestEmail } = usePost();
	// Local state for clear stats dialog
	const [isStatsDialogOpen, setIsStatsDialogOpen] = useState(false);
	const { deleteFn: deleteStats, loading: isDeletingStats } = useDelete();
	// Export monitors functionality
	const { get: fetchMonitorsJson } = useLazyGet();

	// Initialize form with schema and defaults
	const { schema, defaults } = useSettingsForm({ data: fetchedSettings?.settings });

	const emailSwitches: { name: FieldPath<SettingsFormInput>; label: string }[] = [
		{
			name: "systemEmailSecure",
			label: t("pages.settings.form.email.option.secure.label"),
		},
		{ name: "systemEmailPool", label: t("pages.settings.form.email.option.pool.label") },
		{
			name: "systemEmailIgnoreTLS",
			label: t("pages.settings.form.email.option.ignoreTLS.label"),
		},
		{
			name: "systemEmailRequireTLS",
			label: t("pages.settings.form.email.option.requireTLS.label"),
		},
		{
			name: "systemEmailRejectUnauthorized",
			label: t("pages.settings.form.email.option.rejectUnauthorized.label"),
		},
	];

	const form = useForm<SettingsFormInput, unknown, SettingsFormData>({
		resolver: zodResolver(schema),
		defaultValues: defaults,
		mode: "onChange",
	});

	const { watch } = form;
	const emailValues = watch();
	const emailMode = emailValues.systemEmailTransport;
	const savedEmailCredential =
		isEmailPasswordSet && !emailPasswordHasBeenReset &&
		emailCredentialScope(emailValues) === emailCredentialScope(defaults);
	const emailMicrosoftRefresh = emailMode === "smtp" && emailValues.systemEmailAuth === "microsoft-oauth2";
	const emailCredentialKind = emailMode === "resend" ? "apiKey" : emailValues.systemEmailAuth === "xoauth2" ? "accessToken" : "password";
	const emailPresetIndex = EMAIL_PRESETS.findIndex(preset =>
		preset.host === emailValues.systemEmailHost &&
		preset.port === emailValues.systemEmailPort &&
		preset.secure === emailValues.systemEmailSecure &&
		("oauth" in preset) === (emailValues.systemEmailAuth !== "password")
	);
	const canTestEmail = Boolean(
		emailValues.systemEmailAddress &&
			(emailMode === "resend" || emailValues.systemEmailHost) &&
			(emailMode !== "smtp" || emailValues.systemEmailPort !== 25) &&
			(emailMicrosoftRefresh || savedEmailCredential || emailValues.systemEmailPassword)
	);

	// Reset form when defaults change
	useEffect(() => {
		form.reset(defaults);
	}, [defaults, form]);

	// Update isApiKeySet when fetchedSettings changes
	useEffect(() => {
		if (fetchedSettings) {
			setIsApiKeySet(fetchedSettings.pagespeedKeySet);
			setIsEmailPasswordSet(fetchedSettings.emailPasswordSet);
		}
	}, [fetchedSettings]);

	const {
		timezone: selectedTimezoneId,
		timeFormat,
		mode,
		language = "en",
		chartType = "histogram",
	} = useSelector((state: RootState) => state.ui);

	const user = useSelector((state: RootState) => state.auth.user);

	// An empty id is the browser default; resolveTimezone falls back to SYSTEM_TIMEZONE
	const timezoneSelectOptions: TimezoneOption[] = [
		{
			id: "",
			name: t("pages.settings.form.timezone.option.timezone.browserDefault", {
				timezone: SYSTEM_TIMEZONE,
			}),
		},
		...timezoneOptions,
	];
	const selectedTimezone =
		timezoneSelectOptions.find((tz) => tz.id === selectedTimezoneId) ?? null;

	const handleTimezoneChange = (newValue: TimezoneOption | null) => {
		if (!newValue) return;
		dispatch(setTimezone({ timezone: newValue.id }));
	};

	const handleTimeFormatChange = (e: SelectChangeEvent<TimeFormat>) => {
		dispatch(setTimeFormat(e.target.value));
	};

	const handleModeChange = (e: SelectChangeEvent<ThemeMode>) => {
		dispatch(setMode(e.target.value));
	};

	const handleLanguageChange = (e: SelectChangeEvent<string>) => {
		dispatch(setLanguage(e.target.value));
	};

	const handleChartTypeChange = (e: SelectChangeEvent<ChartType>) => {
		dispatch(setChartType(e.target.value));
	};

	const handleResetApiKey = () => {
		form.setValue("pagespeedApiKey", "");
		setApiKeyHasBeenReset(true);
	};

	const handleResetEmailPassword = () => {
		form.setValue("systemEmailPassword", "");
		setEmailPasswordHasBeenReset(true);
	};

	const handleSendTestEmail = async () => {
		const formValues = form.getValues();
		if (!user || !canTestEmail || !await form.trigger([
			"systemEmailHost", "systemEmailPort", "systemEmailAddress", "systemEmailDisplayName", "systemEmailUser",
		])) return;

		await sendTestEmail("/settings/test-email", {
			to: user.email,
			systemEmailTransport: emailMode,
			systemEmailAuth: emailMode === "smtp" ? formValues.systemEmailAuth : "password",
			systemEmailHost: formValues.systemEmailHost || null,
			systemEmailPort: formValues.systemEmailPort || null,
			systemEmailAddress: formValues.systemEmailAddress,
			systemEmailPassword: emailMicrosoftRefresh || savedEmailCredential ? undefined : formValues.systemEmailPassword,
			systemEmailSecure: formValues.systemEmailSecure,
			systemEmailPool: formValues.systemEmailPool,
			systemEmailIgnoreTLS: formValues.systemEmailIgnoreTLS,
			systemEmailRequireTLS: formValues.systemEmailRequireTLS,
			systemEmailRejectUnauthorized: formValues.systemEmailRejectUnauthorized,
			systemEmailUser: formValues.systemEmailUser || null,
			systemEmailDisplayName: formValues.systemEmailDisplayName || null,
			systemEmailTLSServername: formValues.systemEmailTLSServername || null,
			systemEmailConnectionHost: formValues.systemEmailConnectionHost || null,
		});
	};

	const handleClearStats = async () => {
		await deleteStats("/checks/team");
		setIsStatsDialogOpen(false);
	};

	const handleExportMonitors = async () => {
		const res = await fetchMonitorsJson("/monitors/export/json");
		const json = res?.data ?? [];
		if (!json || json.length === 0) {
			return;
		}

		const blob = new Blob([JSON.stringify(json, null, 2)], {
			type: "application/json",
		});
		const url = URL.createObjectURL(blob);

		const link = document.createElement("a");
		link.href = url;
		link.download = "monitors.json";
		document.body.appendChild(link);
		link.click();
		document.body.removeChild(link);
		URL.revokeObjectURL(url);
	};

	const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		if (!file) {
			return;
		}

		if (file.type !== "application/json") {
			toastError("Please select a valid JSON file");
			event.target.value = "";
		}

		try {
			const text = await file.text();
			const monitors = JSON.parse(text);

			if (!Array.isArray(monitors)) {
				toastError("Invalid file format: expected an array of monitors");
				event.target.value = "";
				return;
			}

			await importMonitors("/monitors/import/json", { monitors });

			event.target.value = "";
		} catch (error) {
			toastError("Error parsing JSON file. Please check the file format.");
			event.target.value = "";
		}
	};

	const onSubmit = async (data: SettingsFormData) => {
		// Don't send pagespeedApiKey if it's already set and user hasn't clicked reset
		const dataToSend = { ...data };
		if (isApiKeySet && !apiKeyHasBeenReset) {
			delete (dataToSend as any).pagespeedApiKey;
		}
		if (emailMicrosoftRefresh || savedEmailCredential) {
			delete dataToSend.systemEmailPassword;
		}
		if (emailMode !== "smtp") dataToSend.systemEmailAuth = "password";
		// The server is the one full parser of egress targets. Its validation message reads
		// "egressCheckTargets.<index>: <message>", joined by "; " when there are several.
		const result = await patch(
			"/settings",
			dataToSend as SettingsFormData,
			undefined,
			(message) => {
				const targetError = message
					.split("; ")
					.find((part) => part.startsWith("egressCheckTargets"));
				if (targetError) {
					form.setError("egressCheckTargets", {
						type: "server",
						message: targetError.replace(/^egressCheckTargets(\.\d+)?: /, ""),
					});
				}
			}
		);

		if (result?.success) {
			// The banner stops polling while the egress self-check is off; refetch so a change shows now.
			void mutate("/egress");
			void mutate("/settings");
			// Update API key state from response
			if (result.data) {
				setIsApiKeySet(result.data.pagespeedKeySet);
				setApiKeyHasBeenReset(false);
				setIsEmailPasswordSet(result.data.emailPasswordSet);
				setEmailPasswordHasBeenReset(false);
				form.setValue("systemEmailPassword", "");
			}
		}
	};

	const onError = (errors: unknown) => {
		logger.debug("Form validation errors", errors);
	};

	const revealField = (field: string) => {
		const target = tabForField(field);
		if (visibleTabs.some((tab) => tab.key === target)) {
			handleTabChange(target);
		}
	};

	const languages = Object.keys(i18n.options.resources || {});

	const globalProxyEnabled = watch("globalProxyEnabled");

	// Enabling the proxy with nothing selected preselects the first proxy
	useEffect(() => {
		if (
			globalProxyEnabled &&
			!form.getValues("globalProxyId") &&
			proxyOptions.length > 0
		) {
			form.setValue("globalProxyId", proxyOptions[0].value, {
				shouldValidate: true,
			});
		}
	}, [globalProxyEnabled, proxyOptions, form]);

	return (
		<FormProvider {...form}>
			<BasePage
				headerKey="settings"
				component="form"
				onSubmit={form.handleSubmit(onSubmit, onError)}
			>
				{visibleTabs.length > 1 && (
					<Tabs
						value={activeTab}
						onChange={(_, value: SettingsTabKey) => handleTabChange(value)}
					>
						{visibleTabs.map((tab) => (
							<Tab
								key={tab.key}
								value={tab.key}
								label={t(tab.labelKey)}
							/>
						))}
					</Tabs>
				)}

				{/* general tab */}
				{activeTab === "general" && (
					<Stack gap={theme.spacing(LAYOUT.MD)}>
						<ConfigBox
							title={t("pages.settings.form.timezone.title")}
							subtitle={t("pages.settings.form.timezone.description")}
							rightContent={
								<Stack gap={theme.spacing(LAYOUT.MD)}>
									<Autocomplete
										value={selectedTimezone}
										options={timezoneSelectOptions}
										getOptionLabel={(option: TimezoneOption) => option.name}
										isOptionEqualToValue={(
											option: TimezoneOption,
											value: TimezoneOption
										) => option.id === value.id}
										onChange={(_, newValue: TimezoneOption | null) => {
											handleTimezoneChange(newValue);
										}}
										fieldLabel={t("pages.settings.form.timezone.option.timezone.label")}
									/>
									<Select
										fieldLabel={t("pages.settings.form.timezone.option.timeFormat.label")}
										onChange={handleTimeFormatChange}
										value={timeFormat}
									>
										{TIME_FORMATS.map((format) => (
											<MenuItem
												key={format}
												value={format}
											>
												{t(`pages.settings.form.timezone.option.timeFormat.${format}`)}
											</MenuItem>
										))}
									</Select>
								</Stack>
							}
						/>

						<ConfigBox
							title={t("pages.settings.form.ui.title")}
							subtitle={t("pages.settings.form.ui.description")}
							rightContent={
								<Stack gap={theme.spacing(LAYOUT.MD)}>
									<Select
										value={mode}
										onChange={handleModeChange}
										fieldLabel={t("pages.settings.form.ui.option.theme.label")}
									>
										<MenuItem value="light">
											{t("pages.settings.form.ui.option.theme.light")}
										</MenuItem>
										<MenuItem value="dark">
											{t("pages.settings.form.ui.option.theme.dark")}
										</MenuItem>
									</Select>
									<Select
										value={language}
										onChange={handleLanguageChange}
										fieldLabel={t("pages.settings.form.ui.option.language.label")}
									>
										{languages.map((lang) => (
											<MenuItem
												key={lang}
												value={lang}
											>
												{languageNames[lang] ?? lang}
											</MenuItem>
										))}
									</Select>
									<Select
										value={chartType}
										onChange={handleChartTypeChange}
										fieldLabel={t("pages.settings.form.ui.option.chartType.label")}
									>
										<MenuItem value="histogram">
											{t("pages.settings.form.ui.option.chartType.histogram")}
										</MenuItem>
										<MenuItem value="heatmap">
											{t("pages.settings.form.ui.option.chartType.heatmap")}
										</MenuItem>
									</Select>
									<DummyChart chartType={chartType} />
								</Stack>
							}
						/>
						{/* URL Settings */}
						<ConfigBox
							title={t("pages.settings.form.url.title")}
							subtitle={t("pages.settings.form.url.description")}
							rightContent={
								<FormSwitchField
									name="showURL"
									label={t("pages.settings.form.url.option.showURL.label")}
									labelPlacement="start"
								/>
							}
						/>
						{/* About */}
						<ConfigBox
							title={t("pages.settings.form.about.title")}
							subtitle=""
							rightContent={
								<Stack spacing={2}>
									<Typography variant="body1">
										{t("common.appName")} {__APP_VERSION__}
									</Typography>
									<Typography
										variant="body2"
										sx={{ opacity: 0.6 }}
									>
										{t("pages.settings.form.about.developedBy")}
									</Typography>
									<Link
										href="https://checkmate.so"
										target="_blank"
										rel="noopener noreferrer"
									>
										https://checkmate.so
									</Link>
									<Link
										href="https://github.com/bluewave-labs/checkmate"
										target="_blank"
										rel="noopener noreferrer"
									>
										https://github.com/bluewave-labs/checkmate
									</Link>
								</Stack>
							}
						/>
					</Stack>
				)}

				{/* monitoring tab */}
				{activeTab === "monitoring" && (
					<Stack gap={theme.spacing(LAYOUT.MD)}>
						{/* Global Thresholds */}
						{isAdmin && (
							<ConfigBox
								title={t("pages.settings.form.thresholds.title")}
								subtitle={t("pages.settings.form.thresholds.description")}
								rightContent={
									<Stack spacing={2}>
										<FormSliderField
											name="globalThresholds.cpu"
											fieldLabel={t("pages.settings.form.thresholds.option.cpu.label")}
											valueLabelDisplay="auto"
											min={1}
											max={100}
										/>
										<FormSliderField
											name="globalThresholds.memory"
											fieldLabel={t("pages.settings.form.thresholds.option.memory.label")}
											valueLabelDisplay="auto"
											min={1}
											max={100}
										/>
										<FormSliderField
											name="globalThresholds.disk"
											fieldLabel={t("pages.settings.form.thresholds.option.disk.label")}
											valueLabelDisplay="auto"
											min={1}
											max={100}
										/>

										<FormSliderField
											name="globalThresholds.temperature"
											fieldLabel={t(
												"pages.settings.form.thresholds.option.temperature.label"
											)}
											valueLabelDisplay="auto"
											min={1}
											max={150}
										/>
									</Stack>
								}
							/>
						)}
						{/* Check Retention */}
						{isAdmin && (
							<ConfigBox
								title={t("pages.settings.form.retention.title")}
								subtitle={t("pages.settings.form.retention.description")}
								rightContent={
									<FormSliderField
										name="checkTTL"
										fieldLabel={t("pages.settings.form.retention.option.days.label")}
										min={1}
										max={CHECK_TTL_SENTINEL}
										valueLabelDisplay="auto"
										valueLabelFormat={(value: number) =>
											value >= CHECK_TTL_SENTINEL
												? t("pages.settings.form.retention.option.days.unlimited")
												: `${value}`
										}
										formatDisplayValue={(value: number) =>
											value >= CHECK_TTL_SENTINEL
												? t("pages.settings.form.retention.option.days.unlimited")
												: `${value}`
										}
									/>
								}
							/>
						)}

						{/* Egress self-check */}
						{isAdmin && (
							<ConfigBox
								title={t("pages.settings.form.egress.title")}
								subtitle={t("pages.settings.form.egress.description")}
								rightContent={
									<Stack gap={theme.spacing(LAYOUT.MD)}>
										<FormSwitchField
											name="egressCheckEnabled"
											labelPlacement="start"
											label={t("pages.settings.form.egress.option.enabled.label")}
										/>
										<FormTextField
											name="egressCheckTargets"
											multiline
											minRows={3}
											fieldLabel={t("pages.settings.form.egress.option.targets.label")}
											placeholder={t(
												"pages.settings.form.egress.option.targets.placeholder"
											)}
											helperText={t("pages.settings.form.egress.option.targets.helper", {
												max: EGRESS_TARGETS_MAX,
											})}
										/>
									</Stack>
								}
							/>
						)}

						{/* Heartbeat ping key - Admin Only */}
						{isAdmin && <HeartbeatKeyBox />}

						{/* Demo Monitors - Admin Only */}
						{isAdmin && (
							<ConfigBox
								title={t("pages.settings.form.demoMonitors.title")}
								subtitle={t("pages.settings.form.demoMonitors.description")}
								rightContent={
									<Box>
										<Button
											variant="contained"
											loading={isPostingDemoMonitors}
											onClick={async () => {
												await postDemoMonitors("/monitors/demo", {});
											}}
										>
											{t("common.buttons.addDemo")}
										</Button>
									</Box>
								}
							/>
						)}
					</Stack>
				)}

				{/* email tab */}
				{activeTab === "email" && (
					<Stack gap={theme.spacing(LAYOUT.MD)}>
						{/* Email Settings - Admin Only */}
						{isAdmin && (
							<ConfigBox
								title={t("pages.settings.form.email.title")}
								subtitle={t("pages.settings.form.email.description")}
								leftContent={<Alert severity="info">{t(`${EMAIL_PATH}.transport.${emailMode}.description`)}</Alert>}
								rightContent={
									<Stack gap={theme.spacing(LAYOUT.MD)}>
										<FormSelectField
											name="systemEmailTransport"
											fieldLabel={t(`${EMAIL_PATH}.transport.label`)}
											options={(["smtp", "resend", "probe"] as const).map(value => ({
												value, label: t(`${EMAIL_PATH}.transport.${value}.label`),
											}))}
											onValueChange={value => {
												form.setValue("systemEmailPassword", "");
												if (value !== "smtp") form.setValue("systemEmailAuth", "password");
											}}
										/>
										{emailMode === "smtp" && (
											<Select
												fieldLabel={t(`${EMAIL_PATH}.preset.label`)}
												value={emailPresetIndex < 0 ? "" : String(emailPresetIndex)}
												displayEmpty
												onChange={event => {
													const value = event.target.value;
													if (value === "") {
														form.setValue("systemEmailHost", "", { shouldDirty: true });
														return;
													}
													const preset = EMAIL_PRESETS[Number(value)];
													if (!preset) return;
													form.setValue("systemEmailHost", preset.host, { shouldDirty: true });
													form.setValue("systemEmailPort", preset.port, { shouldDirty: true });
													form.setValue("systemEmailSecure", preset.secure, { shouldDirty: true });
													form.setValue("systemEmailAuth", "oauth" in preset ? "microsoft-oauth2" : "password", { shouldDirty: true });
													form.setValue("systemEmailPassword", "");
													void form.trigger(["systemEmailPort", "systemEmailHost"]);
												}}
											>
												<MenuItem value="">{t(`${EMAIL_PATH}.preset.custom`)}</MenuItem>
												{EMAIL_PRESETS.map((preset, index) => (
													<MenuItem key={preset.label} value={String(index)}>{preset.label}</MenuItem>
												))}
											</Select>
										)}
										{emailMode !== "resend" && (
											<>
												<FormTextField
													name="systemEmailHost"
													fieldLabel={t(emailMode === "smtp" ? `${EMAIL_PATH}.smtpHost` : `${EMAIL_PATH}.option.host.label`)}
													placeholder={t(`${EMAIL_PATH}.option.host.placeholder`)}
												/>
												<FormNumberField
													name="systemEmailPort"
													fieldLabel={t(`${EMAIL_PATH}.option.port.label`)}
													placeholder={t(`${EMAIL_PATH}.option.port.placeholder`)}
												/>
											</>
										)}

										{/* Email Address */}
										<FormTextField
											name="systemEmailAddress"
											type="email"
											fieldLabel={t(`${EMAIL_PATH}.senderAddress`)}
											placeholder={t(
												"pages.settings.form.email.option.address.placeholder"
											)}
										/>

										{/* Email Display Name (Optional) */}
										<FormTextField
											name="systemEmailDisplayName"
											fieldLabel={t("pages.settings.form.email.option.displayName.label")}
											placeholder={t(
												"pages.settings.form.email.option.displayName.placeholder"
											)}
										/>

										{/* Email User (Optional) */}
										{emailMode !== "resend" && (
											<FormTextField
												name="systemEmailUser"
												fieldLabel={t(`${EMAIL_PATH}.option.user.label`)}
												placeholder={t(`${EMAIL_PATH}.option.user.placeholder`)}
											/>
										)}
										{emailMode === "smtp" && (
											<>
												<FormSwitchField
													name="systemEmailSecure"
													label={t(`${EMAIL_PATH}.implicitTls`)}
													labelPlacement="start"
												/>
												<FormSelectField
													name="systemEmailAuth"
													fieldLabel={t(`${EMAIL_PATH}.authentication.label`)}
													options={(["password", "xoauth2", "microsoft-oauth2"] as const).map(value => ({
														value, label: t(`${EMAIL_PATH}.authentication.${value}`),
													}))}
													onValueChange={() => form.setValue("systemEmailPassword", "")}
												/>
												{emailCredentialKind === "accessToken" && <Alert severity="warning">{t(`${EMAIL_PATH}.oauthHelp`)}</Alert>}
												{emailMicrosoftRefresh && <Alert severity="info">{t(`${EMAIL_PATH}.microsoftRefreshHelp`)}</Alert>}
											</>
										)}

										{/* Email Password with Reset Pattern */}
										{emailMicrosoftRefresh ? null : savedEmailCredential ? (
											<Box>
												<FieldLabel>
													{t(`${EMAIL_PATH}.credentialStored`)}
												</FieldLabel>
												<Stack
													direction="row"
													alignItems="center"
													gap={theme.spacing(LAYOUT.XS)}
												>
													<Button
														variant="contained"
														color="error"
														size="small"
														onClick={handleResetEmailPassword}
													>
														{t("common.buttons.reset")}
													</Button>
												</Stack>
											</Box>
										) : (
											<FormTextField
												name="systemEmailPassword"
												type="password"
												fieldLabel={t(`${EMAIL_PATH}.credential.${emailCredentialKind}`)}
												autoComplete="new-password"
											/>
										)}

										{emailMode === "probe" && (
											<>
												<FormTextField
													name="systemEmailTLSServername"
													fieldLabel={t(`${EMAIL_PATH}.option.tlsServername.label`)}
													placeholder={t(`${EMAIL_PATH}.option.tlsServername.placeholder`)}
												/>
												<FormTextField
													name="systemEmailConnectionHost"
													fieldLabel={t(`${EMAIL_PATH}.option.connectionHost.label`)}
													placeholder={t(`${EMAIL_PATH}.option.connectionHost.placeholder`)}
												/>
												<Box display="flex" flexDirection="column" gap={theme.spacing(LAYOUT.XS)}>
													{emailSwitches.map(({ name, label }) => (
														<FormSwitchField key={name} name={name} label={label} labelPlacement="start" />
													))}
												</Box>
											</>
										)}

										{/* Test Email Button */}
										<Box>
											<Button
												variant="contained"
												loading={isSendingTestEmail}
												onClick={handleSendTestEmail}
												disabled={!canTestEmail}
											>
												{t("common.buttons.sendTestEmail")}
											</Button>
										</Box>
									</Stack>
								}
							/>
						)}
						{isAdmin && <EmailTemplatesSettings defaultRecipient={user?.email} />}
					</Stack>
				)}

				{/* integrations tab */}
				{activeTab === "integrations" && (
					<Stack gap={theme.spacing(LAYOUT.MD)}>
						{isAdmin && (
							<ConfigBox
								title={t("pages.settings.form.globalProxy.title")}
								subtitle={t("pages.settings.form.globalProxy.description")}
								rightContent={
									proxyOptions.length > 0 ? (
										<Stack>
											<FormSwitchField
												name="globalProxyEnabled"
												labelPlacement="start"
												label={t("pages.settings.form.globalProxy.option.enabled.label")}
											/>
											{globalProxyEnabled && (
												<FormSelectField
													fieldLabel={t(
														"pages.settings.form.globalProxy.option.proxy.label"
													)}
													name="globalProxyId"
													options={proxyOptions}
												/>
											)}
										</Stack>
									) : (
										<TextLink
											text={t("pages.settings.form.globalProxy.option.empty.text")}
											linkText={t("pages.settings.form.globalProxy.option.empty.link")}
											href="/proxies"
										/>
									)
								}
							/>
						)}
						{isAdmin && (
							<ConfigBox
								title={t("pages.settings.form.pagespeed.title")}
								subtitle={t("pages.settings.form.pagespeed.description")}
								rightContent={
									<>
										{(isApiKeySet === false || apiKeyHasBeenReset === true) && (
											<FormTextField
												name="pagespeedApiKey"
												type="password"
												fieldLabel={t(
													"pages.settings.form.pagespeed.option.apiKey.label"
												)}
												placeholder={t(
													"pages.settings.form.pagespeed.option.apiKey.placeholder"
												)}
											/>
										)}

										{isApiKeySet === true && apiKeyHasBeenReset === false && (
											<Box>
												<FieldLabel>
													{t("pages.settings.form.pagespeed.option.apiKey.labelSet")}
												</FieldLabel>
												<Button
													onClick={handleResetApiKey}
													variant="contained"
													color="error"
												>
													{t("common.buttons.reset")}
												</Button>
											</Box>
										)}
									</>
								}
							/>
						)}
					</Stack>
				)}

				{/* data tab */}
				{activeTab === "data" && (
					<Stack gap={theme.spacing(LAYOUT.MD)}>
						{/* Export Monitors - Admin Only */}
						{isAdmin && (
							<ConfigBox
								title={t("pages.settings.form.importExportMonitors.title")}
								subtitle={t("pages.settings.form.importExportMonitors.description")}
								rightContent={
									<Stack
										gap={theme.spacing(LAYOUT.MD)}
										direction={"row"}
									>
										<input
											id="monitor-import-input"
											type="file"
											accept=".json"
											style={{ display: "none" }}
											onChange={handleFileSelect}
										/>
										<Button
											variant="contained"
											onClick={() =>
												document.getElementById("monitor-import-input")?.click()
											}
											disabled={isImportingMonitors}
										>
											{t("common.buttons.importFromJSON")}
										</Button>
										<Button
											variant="contained"
											onClick={handleExportMonitors}
										>
											{t("common.buttons.exportToJSON")}
										</Button>
									</Stack>
								}
							/>
						)}
						{/* Clear All Stats */}
						{isAdmin && (
							<ConfigBox
								title={t("pages.settings.form.stats.title")}
								subtitle={t("pages.settings.form.stats.description")}
								rightContent={
									<Button
										variant="contained"
										color="error"
										onClick={() => setIsStatsDialogOpen(true)}
									>
										{t("common.buttons.clear")}
									</Button>
								}
							/>
						)}

						{/* Remove All Monitors - Admin Only */}
						{isAdmin && (
							<ConfigBox
								title={t("pages.settings.form.removeMonitors.title")}
								subtitle={t("pages.settings.form.removeMonitors.description")}
								rightContent={
									<Box>
										<Button
											variant="contained"
											color="error"
											loading={isDeletingAllMonitors}
											onClick={() => setIsDemoMonitorsDialogOpen(true)}
										>
											{t("common.buttons.removeMonitors")}
										</Button>
									</Box>
								}
							/>
						)}
					</Stack>
				)}

				{/* private nodes tab */}
				{activeTab === "nodes" && isAdmin && <ProbeNodesSettings />}

				{/* Clear Stats Confirmation Dialog */}
				<Dialog
					open={isStatsDialogOpen}
					title={t("pages.settings.form.stats.dialog.title")}
					content={t("pages.settings.form.stats.dialog.description")}
					onCancel={() => setIsStatsDialogOpen(false)}
					onConfirm={handleClearStats}
					loading={isDeletingStats}
				/>

				{/* Delete All Monitors Confirmation Dialog */}
				<Dialog
					open={isDemoMonitorsDialogOpen}
					title={t("pages.settings.form.removeMonitors.dialog.title")}
					content={t("pages.settings.form.removeMonitors.dialog.description")}
					onCancel={() => setIsDemoMonitorsDialogOpen(false)}
					onConfirm={async () => {
						await deleteAllMonitors("/monitors/");
						setIsDemoMonitorsDialogOpen(false);
					}}
					loading={isDeletingAllMonitors}
					confirmColor="error"
					confirmText={t("common.buttons.removeMonitors")}
				>
					<Typography variant="body1">
						{t("pages.settings.form.removeMonitors.dialog.paragraph")}
					</Typography>
				</Dialog>

				<Stack
					direction="row"
					justifyContent="flex-end"
					alignItems="center"
					gap={theme.spacing(LAYOUT.MD)}
					display={activeTab === "nodes" ? "none" : "flex"}
					sx={{
						position: "sticky",
						bottom: 0,
						padding: theme.spacing(LAYOUT.MD),
						zIndex: 1000,
					}}
				>
					{/* Validation Error Display */}
					{Object.keys(form.formState.errors).length > 0 && (
						<Alert severity="error">
							<Typography
								variant="body2"
								sx={{ fontWeight: 600, mb: 1 }}
							>
								{t("pages.settings.form.validation.errorMessage")}
							</Typography>
							<Box
								component="ul"
								sx={{ m: 0, pl: 2 }}
							>
								{flattenFieldErrors(form.formState.errors).map(({ path, message }) => {
									const labelKey = FIELD_LABEL_KEY[path];
									// Labels read "Name - explanation"; keep the name.
									const label = labelKey ? t(labelKey).split(" - ")[0] : path;
									return (
										<li key={path}>
											<Typography variant="body2">
												<Link
													component="button"
													type="button"
													variant="body2"
													color={theme.palette.error.main}
													onClick={() => revealField(path)}
												>
													<strong>{label}</strong>
												</Link>
												{message ? `: ${message}` : ""}
											</Typography>
										</li>
									);
								})}
							</Box>
						</Alert>
					)}

					<Button
						loading={isSaving}
						type="submit"
						variant="contained"
						color="primary"
						disabled={!form.formState.isValid}
					>
						{t("common.buttons.save")}
					</Button>
				</Stack>
			</BasePage>
		</FormProvider>
	);
};

export default SettingsPage;
