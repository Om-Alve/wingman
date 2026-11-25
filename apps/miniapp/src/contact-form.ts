import { type NewContactInput, NewContactInputSchema, normalizeHandle } from "@backchannel/shared";

export type ContactForm = {
  name: string;
  company: string;
  role: string;
  telegramHandle: string;
  email: string;
  note: string;
};

export type ContactField = keyof ContactForm;

export const EMPTY_CONTACT_FORM: ContactForm = {
  name: "",
  company: "",
  role: "",
  telegramHandle: "",
  email: "",
  note: "",
};

export type FieldErrors = Partial<Record<ContactField, string>>;

export type FormCheck = { ok: true; input: NewContactInput } | { ok: false; errors: FieldErrors };

const OPTIONAL_FIELDS = ["role", "telegramHandle", "email", "note"] as const;

function candidateInput(form: ContactForm): Record<string, string> {
  const candidate: Record<string, string> = { name: form.name, company: form.company };
  for (const field of OPTIONAL_FIELDS) {
    const value = form[field].trim();
    if (value !== "")
      candidate[field] = field === "telegramHandle" ? normalizeHandle(value) : value;
  }
  return candidate;
}

function isContactField(key: PropertyKey | undefined): key is ContactField {
  return typeof key === "string" && key in EMPTY_CONTACT_FORM;
}

export function checkContactForm(form: ContactForm): FormCheck {
  const parsed = NewContactInputSchema.safeParse(candidateInput(form));
  if (parsed.success) return { ok: true, input: parsed.data };
  const errors: FieldErrors = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path[0];
    if (isContactField(field) && errors[field] === undefined) errors[field] = issue.message;
  }
  return { ok: false, errors };
}
