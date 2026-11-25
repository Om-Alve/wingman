import { z } from "zod";

export const IsoDateTimeSchema = z.iso.datetime({ offset: true });
