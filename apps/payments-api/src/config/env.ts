export interface ApiConfig {
  accessToken: string;
  webhookSecret: string;
  webhookUrl: string;
  allowedOrigins: Set<string>;
  port: number;
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Variável de ambiente obrigatória ausente: ${name}`);
  return value;
}

export function createConfig(): ApiConfig {
  return {
    accessToken: requiredEnv('MERCADO_PAGO_ACCESS_TOKEN'),
    webhookSecret: requiredEnv('MERCADO_PAGO_WEBHOOK_SECRET'),
    webhookUrl: requiredEnv('MERCADO_PAGO_WEBHOOK_URL'),
    allowedOrigins: new Set(
      requiredEnv('PAYMENTS_API_ALLOWED_ORIGINS')
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
    port: Number(process.env.PORT || 8081),
  };
}
