const read = (key: string): string => {
  const value = import.meta.env[key];
  return typeof value === 'string' ? value.trim() : '';
};

export const env = {
  useMocks: read('VITE_USE_MOCKS') !== 'false',
  keycloakUrl: read('VITE_KEYCLOAK_URL'),
  keycloakRealm: read('VITE_KEYCLOAK_REALM'),
  keycloakClientId: read('VITE_KEYCLOAK_CLIENT_ID'),
  n8nWakeWebhook: read('VITE_N8N_WAKE_WEBHOOK_URL'),
  n8nSleepWebhook: read('VITE_N8N_SLEEP_WEBHOOK_URL'),
  postmarkToken: read('VITE_POSTMARK_SERVER_TOKEN'),
  postmarkSender: read('VITE_POSTMARK_FROM_EMAIL'),
  ntfyTopicUrl: read('VITE_NTFY_TOPIC_URL'),
  openProjectBaseUrl: read('VITE_OPENPROJECT_BASE_URL'),
  openProjectToken: read('VITE_OPENPROJECT_TOKEN'),
  nextcloudBaseUrl: read('VITE_NEXTCLOUD_BASE_URL'),
  nextcloudUser: read('VITE_NEXTCLOUD_USER'),
  nextcloudAppPassword: read('VITE_NEXTCLOUD_APP_PASSWORD'),
  hedgeDocBaseUrl: read('VITE_HEDGEDOC_BASE_URL'),
  hedgeDocToken: read('VITE_HEDGEDOC_TOKEN'),
  githubRepo: read('VITE_GITHUB_REPOSITORY'),
  githubToken: read('VITE_GITHUB_TOKEN'),
};
