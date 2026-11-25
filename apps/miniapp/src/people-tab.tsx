import {
  type ContactDossier,
  type NewContactInput,
  parseTelegramHandle,
} from "@backchannel/shared";
import { useState } from "preact/hooks";
import type { Api, ApiFailure } from "./api";
import {
  type ContactField,
  type ContactForm,
  checkContactForm,
  EMPTY_CONTACT_FORM,
  type FieldErrors,
} from "./contact-form";
import { errorMessage, fromResult, useLoadable } from "./loadable";
import type { TelegramPort } from "./telegram";

type Props = { api: Api; telegram: TelegramPort };

type RowAction =
  | { kind: "idle" }
  | { kind: "confirm"; id: string }
  | { kind: "deleting"; id: string };

type Submit = { kind: "idle" } | { kind: "saving" } | { kind: "failed"; message: string };

function contactLine(contact: ContactDossier): string {
  return [contact.company, contact.role].filter(Boolean).join(", ");
}

function ContactRow({
  contact,
  action,
  onAsk,
  onCancel,
  onConfirm,
}: {
  contact: ContactDossier;
  action: RowAction;
  onAsk(): void;
  onCancel(): void;
  onConfirm(): void;
}) {
  const mine = action.kind !== "idle" && action.id === contact.id;
  return (
    <li class="row contact">
      <div class="contact-text">
        <span class="contact-name">{contact.name}</span>
        {contactLine(contact) && <span class="hint">{contactLine(contact)}</span>}
        {contact.telegramHandle && <span class="accent">@{contact.telegramHandle}</span>}
      </div>
      {mine ? (
        <div class="confirm">
          <span class="hint">Delete {contact.name}?</span>
          <button
            type="button"
            class="button destructive"
            disabled={action.kind === "deleting"}
            onClick={onConfirm}
          >
            Yes, delete
          </button>
          <button type="button" class="button plain" onClick={onCancel}>
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          class="button plain destructive-text"
          aria-label={`Delete ${contact.name}`}
          onClick={onAsk}
        >
          Delete
        </button>
      )}
    </li>
  );
}

type FieldKind = "text" | "email" | "multiline";

type FieldProps = {
  field: ContactField;
  label: string;
  form: ContactForm;
  errors: FieldErrors;
  onInput(field: ContactField, value: string): void;
  kind?: FieldKind;
  placeholder?: string;
};

function Field({ field, label, form, errors, onInput, kind = "text", placeholder }: FieldProps) {
  const id = `contact-${field}`;
  const error = errors[field];
  const shared = {
    id,
    value: form[field],
    placeholder,
    "aria-invalid": error !== undefined,
    "aria-describedby": error === undefined ? undefined : `${id}-error`,
    onInput: (event: { currentTarget: { value: string } }) =>
      onInput(field, event.currentTarget.value),
  };
  return (
    <div class="field">
      <label for={id}>{label}</label>
      {kind === "multiline" && <textarea rows={2} {...shared} />}
      {kind === "email" && <input type="email" autoComplete="off" {...shared} />}
      {kind === "text" && <input type="text" autoComplete="off" {...shared} />}
      {error !== undefined && (
        <p class="field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

function AddPersonForm({
  telegram,
  onAdd,
}: {
  telegram: TelegramPort;
  onAdd(input: NewContactInput): Promise<ApiFailure | null>;
}) {
  const [form, setForm] = useState<ContactForm>(EMPTY_CONTACT_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submit, setSubmit] = useState<Submit>({ kind: "idle" });
  const [scanNote, setScanNote] = useState<string | null>(null);

  const onInput = (field: ContactField, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };

  const scan = async () => {
    const text = await telegram.scanQr();
    if (text === null) return;
    const handle = parseTelegramHandle(text);
    setScanNote(handle === null ? "No Telegram handle in that code" : null);
    if (handle !== null) onInput("telegramHandle", handle);
  };

  const onSubmit = async (event: Event) => {
    event.preventDefault();
    const check = checkContactForm(form);
    if (!check.ok) {
      setErrors(check.errors);
      return;
    }
    setSubmit({ kind: "saving" });
    const failure = await onAdd(check.input);
    if (failure === null) {
      setForm(EMPTY_CONTACT_FORM);
      setScanNote(null);
      setSubmit({ kind: "idle" });
    } else {
      setSubmit({ kind: "failed", message: errorMessage(failure.error) });
    }
  };

  const fieldProps = { form, errors, onInput };
  return (
    <form class="card form" noValidate onSubmit={onSubmit} aria-label="Add person">
      <h2 class="section-title">Add person</h2>
      <Field field="name" label="Name" {...fieldProps} />
      <Field field="company" label="Company" {...fieldProps} />
      <Field field="role" label="Role" {...fieldProps} />
      <Field field="telegramHandle" label="Telegram handle" placeholder="@handle" {...fieldProps} />
      {telegram.canScanQr && (
        <button type="button" class="button plain" onClick={scan}>
          Scan QR
        </button>
      )}
      {scanNote !== null && <p class="field-error">{scanNote}</p>}
      <Field field="email" label="Email" kind="email" {...fieldProps} />
      <Field field="note" label="Note" kind="multiline" {...fieldProps} />
      {submit.kind === "failed" && <p class="error">{submit.message}</p>}
      <button type="submit" class="button" disabled={submit.kind === "saving"}>
        Add person
      </button>
    </form>
  );
}

export function PeopleTab({ api, telegram }: Props) {
  const contacts = useLoadable(async () =>
    fromResult(await api.listContacts(), (body) => body.contacts),
  );
  const [action, setAction] = useState<RowAction>({ kind: "idle" });
  const [notice, setNotice] = useState<string | null>(null);
  const list = contacts.state.kind === "ready" ? contacts.state.data : null;

  const confirmDelete = async (id: string) => {
    setAction({ kind: "deleting", id });
    const result = await api.deleteContact(id);
    setAction({ kind: "idle" });
    if (!result.ok) {
      setNotice(errorMessage(result.error));
      return;
    }
    setNotice(null);
    contacts.update((current) => current.filter((contact) => contact.id !== id));
  };

  const loadDemo = async () => {
    const result = await api.loadDemoContacts();
    if (result.ok) contacts.setData(result.contacts);
    setNotice(result.ok ? null : errorMessage(result.error));
  };

  const add = async (input: NewContactInput): Promise<ApiFailure | null> => {
    const result = await api.addContact(input);
    if (!result.ok) return result;
    if (contacts.state.kind === "ready") contacts.update((current) => [...current, result.contact]);
    else contacts.reload();
    return null;
  };

  return (
    <>
      <section class="card">
        <h2 class="section-title">People</h2>
        {contacts.state.kind === "loading" && <p class="hint">Loading</p>}
        {contacts.state.kind === "error" && <p class="error">{contacts.state.message}</p>}
        {list !== null && list.length === 0 && (
          <>
            <p class="hint">No people yet.</p>
            <button type="button" class="button" onClick={loadDemo}>
              Load demo people
            </button>
          </>
        )}
        {list !== null && list.length > 0 && (
          <ul class="rows" aria-label="People">
            {list.map((contact) => (
              <ContactRow
                key={contact.id}
                contact={contact}
                action={action}
                onAsk={() => setAction({ kind: "confirm", id: contact.id })}
                onCancel={() => setAction({ kind: "idle" })}
                onConfirm={() => confirmDelete(contact.id)}
              />
            ))}
          </ul>
        )}
        {notice !== null && <p class="error">{notice}</p>}
      </section>
      <AddPersonForm telegram={telegram} onAdd={add} />
    </>
  );
}
