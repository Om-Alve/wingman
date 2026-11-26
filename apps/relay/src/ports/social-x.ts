import { z } from "zod";
import { tidy } from "../text";
import type { Fetch } from "./fetch";
import type { Finding, SocialPort } from "./research";

export const X_API_URL = "https://api.x.com/2";

export type FindHandle = (name: string, company: string) => Promise<string | null>;

export type XSocialOptions = { bearerToken: string; fetchImpl: Fetch; findHandle: FindHandle };

export const X_MAX_POSTS = 5;
const POST_TEXT_CHARS = 1_000;

const HandleSchema = z.string().regex(/^[A-Za-z0-9_]{1,15}$/);

const UserSchema = z.object({
  data: z
    .object({ id: z.string().regex(/^\d{1,19}$/), name: z.string(), username: HandleSchema })
    .optional(),
});

const PostsSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.string().regex(/^\d{1,19}$/),
        text: z.string(),
        created_at: z.iso.datetime({ offset: true }).optional().catch(undefined),
      }),
    )
    .optional(),
});

function postLabel(createdAt: string | undefined): string {
  if (createdAt === undefined) return "X";
  const day = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(createdAt));
  return `X, ${day}`;
}

export function createXSocial({ bearerToken, fetchImpl, findHandle }: XSocialOptions): SocialPort {
  async function get(path: string): Promise<unknown> {
    const response = await fetchImpl(`${X_API_URL}${path}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${bearerToken}` },
    });
    if (!response.ok) throw new Error(`X: ${response.status}`);
    return response.json().catch(() => null);
  }

  return {
    async recentPosts({ name, company }) {
      const handle = HandleSchema.safeParse(await findHandle(name, company));
      if (!handle.success) return [];
      const user = UserSchema.safeParse(await get(`/users/by/username/${handle.data}`));
      if (!user.success) throw new Error("X: 200 with an unexpected user");
      if (user.data.data === undefined) return [];
      const { id, name: displayName, username } = user.data.data;
      const query = new URLSearchParams({
        max_results: String(X_MAX_POSTS),
        exclude: "retweets,replies",
        "post.fields": "created_at",
      });
      const posts = PostsSchema.safeParse(await get(`/users/${id}/tweets?${query.toString()}`));
      if (!posts.success) throw new Error("X: 200 with unexpected posts");
      return (posts.data.data ?? []).slice(0, X_MAX_POSTS).map(
        (post): Finding => ({
          title: `${tidy(displayName, 80)} on X`,
          url: `https://x.com/${username}/status/${post.id}`,
          text: tidy(post.text, POST_TEXT_CHARS),
          ...(post.created_at === undefined ? {} : { publishedAt: post.created_at.slice(0, 10) }),
          label: postLabel(post.created_at),
        }),
      );
    },
  };
}
