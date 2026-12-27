import { useMemo } from "react";
import { z } from "zod";
import { notificationSchema } from "@/Validation/notifications";
import type { NotificationFormData } from "@/Validation/notifications";
import type { Notification } from "@/Types/Notification";

interface UseNotificationFormOptions {
	data?: Notification | null;
}

function buildDefaults(data: Notification | null): NotificationFormData {
	return {
		type: data?.type ?? "email",
		notificationName: data?.notificationName || "",
		address: data?.address || "",
		accessToken: data?.accessToken || "",
		accountSid: data?.accountSid || "",
		phone: data?.phone || "",
		twilioPhoneNumber: data?.twilioPhoneNumber || "",
		homeserverUrl: data?.homeserverUrl || "",
		roomId: data?.roomId || "",
		topic: data?.topic || "",
	};
}

export const useNotificationForm = ({ data = null }: UseNotificationFormOptions = {}) => {
	return useMemo(() => {
		const defaults = buildDefaults(data);
		const schema = data?.accessTokenSet
			? z.preprocess((input) => {
				if (typeof input !== "object" || input === null) return input;
				const value = input as Record<string, unknown>;
				return value.accessToken === "" ? { ...value, accessToken: "__preserve_existing_credential__" } : input;
			}, notificationSchema).transform((value) => "accessToken" in value ? { ...value, accessToken: "" } : value)
			: notificationSchema;
		return { schema: schema as typeof notificationSchema, defaults };
	}, [data]);
};
