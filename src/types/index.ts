// src/types/index.ts

export type Tool = {
    name: string;
    description: string;
    inputSchema?: any;
    input_schema?: any;
};

export type ActionResult<TData = any> = {
    success: boolean;
    message: string;
    error?: string;
    data?: TData;
    screenshot?: string;
};
