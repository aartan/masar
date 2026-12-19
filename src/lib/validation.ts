import { z } from "zod";

import {
  BOARD_TYPES,
  DUE_FILTERS,
  IMAGE_KINDS,
  LABEL_COLORS,
  PRIORITIES,
  TASK_COMPLEXITIES,
  TASK_SORTS,
} from "@/lib/constants";
import { isSupportedImageMime } from "@/lib/image-file";

const idSchema = z.string().trim().min(1, "Invalid id").max(80);
const nameSchema = (max: number, label: string) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be ${max} characters or fewer`);

export const emailSchema = z
  .string()
  .trim()
  .min(1, "Enter your email address.")
  .pipe(z.email("Enter a valid email address."));

export const dateOnlySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date")
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return (
      !Number.isNaN(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value
    );
  }, "Use a valid date");

export const boardCreateSchema = z.object({
  name: nameSchema(80, "Space name"),
  description: z.string().trim().max(400).nullish(),
  type: z.enum(BOARD_TYPES).optional(),
  projectId: idSchema.optional(),
  folderId: idSchema.nullish(),
});

export const boardUpdateSchema = z
  .object({
    name: nameSchema(80, "Space name").optional(),
    description: z.string().trim().max(400).nullable().optional(),
    projectId: idSchema.optional(),
    folderId: idSchema.nullish(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Nothing to update",
  });

export const folderCreateSchema = z.object({
  projectId: idSchema,
  parentId: idSchema.nullish(),
  name: nameSchema(80, "Folder name"),
});

export const folderUpdateSchema = z
  .object({
    name: nameSchema(80, "Folder name").optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Nothing to update",
  });

export const moveFolderSchema = z.object({
  parentId: idSchema.nullish(),
  index: z.number().int().min(0).max(100000),
});

export const projectCreateSchema = z.object({
  name: nameSchema(80, "Project name"),
  description: z.string().trim().max(400).nullish(),
});

export const projectUpdateSchema = z
  .object({
    name: nameSchema(80, "Project name").optional(),
    description: z.string().trim().max(400).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Nothing to update",
  });

export const reorderProjectsSchema = z.object({
  projectIds: z.array(idSchema).min(1).max(200),
});

/** Move spaces into a project/folder and set the target container's order. */
export const moveBoardSchema = z.object({
  projectId: idSchema,
  folderId: idSchema.nullish(),
  boardIds: z.array(idSchema).min(1).max(1000),
});

export const deleteProjectSchema = z.object({
  confirmation: z
    .string()
    .trim()
    .min(1, "Type the project name exactly to confirm.")
    .max(80),
});

export const whiteboardSceneSchema = z.object({
  scene: z.string(),
});

export const noteDocumentSchema = z.object({
  format: z.enum(["rich", "markdown"]).optional(),
  document: z.string().optional(),
  markdown: z.string().max(2 * 1024 * 1024).nullish(),
});

/** Multipart fields accepted by the shared image upload route. */
export const imageUploadSchema = z.object({
  kind: z.enum(IMAGE_KINDS).default("general"),
});

/** Payload that writes a whiteboard image's bytes into the local cache. */
export const imageCachePutSchema = z.object({
  dataURL: z.string().trim().min(5).max(32 * 1024 * 1024),
});

export const columnCreateSchema = z.object({
  name: nameSchema(60, "Column name"),
  isDone: z.boolean().optional(),
});

export const columnUpdateSchema = z
  .object({
    name: nameSchema(60, "Column name").optional(),
    isDone: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Nothing to update",
  });

export const reorderColumnsSchema = z.object({
  columnIds: z.array(idSchema).min(1).max(50),
});

export const reorderBoardsSchema = z.object({
  boardIds: z.array(idSchema).min(1).max(100),
});

export const taskCreateSchema = z.object({
  columnId: idSchema,
  title: nameSchema(200, "Title"),
  description: z.string().trim().max(5000).nullish(),
  priority: z.enum(PRIORITIES).optional(),
  complexity: z.enum(TASK_COMPLEXITIES).nullish(),
  dueDate: dateOnlySchema.nullish(),
  labelIds: z.array(idSchema).max(20).optional(),
});

export const taskUpdateSchema = z
  .object({
    title: nameSchema(200, "Title").optional(),
    description: z.string().trim().max(5000).nullable().optional(),
    priority: z.enum(PRIORITIES).optional(),
    complexity: z.enum(TASK_COMPLEXITIES).nullable().optional(),
    dueDate: dateOnlySchema.nullable().optional(),
    labelIds: z.array(idSchema).max(20).optional(),
    columnId: idSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Nothing to update",
  });

export const reorderTasksSchema = z.object({
  columns: z
    .array(
      z.object({
        columnId: idSchema,
        taskIds: z.array(idSchema).max(1000),
      }),
    )
    .min(1)
    .max(50),
});

function isSupportedImageDataUrl(value: string): boolean {
  if (!value.startsWith("data:")) return false;
  const comma = value.indexOf(",");
  if (comma < 5) return false;
  const metadata = value.slice(5, comma);
  return isSupportedImageMime(metadata.split(";", 1)[0]);
}

/**
 * Add an image to a task. Premium uploads send the image id returned by
 * `POST /api/images`; the free/offline fallback sends the image as a data URL.
 * Exactly one source must be present.
 */
/** Promote an embedded task attachment to an already-uploaded R2 image. */
export const taskImageReuploadSchema = z.object({
  imageId: z.string().trim().min(1).max(120),
});

export const taskImageCreateSchema = z
  .object({
    imageId: z.string().trim().min(1).max(120).optional(),
    dataURL: z
      .string()
      .trim()
      .min(5)
      .max(3 * 1024 * 1024)
      .refine((value) => isSupportedImageDataUrl(value), {
        message: "Use a PNG, JPEG, GIF, WebP or AVIF image.",
      })
      .optional(),
    name: z.string().trim().max(255).nullish(),
  })
  .refine((value) => Boolean(value.imageId) !== Boolean(value.dataURL), {
    message: "Provide exactly one image source",
  });

export const subtaskCreateSchema = z.object({
  title: nameSchema(200, "Subtask"),
});

export const subtaskUpdateSchema = z
  .object({
    title: nameSchema(200, "Subtask").optional(),
    completed: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Nothing to update",
  });

export const commentCreateSchema = z.object({
  body: z
    .string()
    .trim()
    .min(1, "Comment cannot be empty")
    .max(2000, "Comment must be 2,000 characters or fewer"),
  author: z.string().trim().max(80).optional(),
});

export const labelCreateSchema = z.object({
  name: nameSchema(40, "Label name"),
  color: z.enum(LABEL_COLORS).optional(),
});

export const labelUpdateSchema = z
  .object({
    name: nameSchema(40, "Label name").optional(),
    color: z.enum(LABEL_COLORS).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Nothing to update",
  });

export const taskQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  priority: z.enum(PRIORITIES).optional(),
  label: idSchema.optional(),
  due: z.enum(DUE_FILTERS).optional(),
  sort: z.enum(TASK_SORTS).optional(),
});

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(100),
});

export const signupStartSchema = z.object({
  name: nameSchema(80, "Name"),
  email: emailSchema,
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(128, "Password must be 128 characters or fewer."),
  demoContent: z.boolean().optional().default(false),
});

export type BoardCreateInput = z.infer<typeof boardCreateSchema>;
export type BoardUpdateInput = z.infer<typeof boardUpdateSchema>;
export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;
export type ProjectUpdateInput = z.infer<typeof projectUpdateSchema>;
export type MoveBoardInput = z.infer<typeof moveBoardSchema>;
export type FolderCreateInput = z.infer<typeof folderCreateSchema>;
export type FolderUpdateInput = z.infer<typeof folderUpdateSchema>;
export type MoveFolderInput = z.infer<typeof moveFolderSchema>;
export type WhiteboardSceneInput = z.infer<typeof whiteboardSceneSchema>;
export type NoteDocumentInput = z.infer<typeof noteDocumentSchema>;
export type ColumnCreateInput = z.infer<typeof columnCreateSchema>;
export type ColumnUpdateInput = z.infer<typeof columnUpdateSchema>;
export type TaskCreateInput = z.infer<typeof taskCreateSchema>;
export type TaskUpdateInput = z.infer<typeof taskUpdateSchema>;
export type ReorderTasksInput = z.infer<typeof reorderTasksSchema>;
export type SubtaskUpdateInput = z.infer<typeof subtaskUpdateSchema>;
export type LabelCreateInput = z.infer<typeof labelCreateSchema>;
export type LabelUpdateInput = z.infer<typeof labelUpdateSchema>;
