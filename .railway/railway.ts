import { defineRailway, project, service } from "railway/iac";

export const partial = "quants-trade";

export default defineRailway(() => {
  const app = service("quants-trade", {
    build: { buildEnvironment: "V3", builder: "DOCKERFILE", dockerfilePath: "deploy/railway.Dockerfile" },
    healthcheck: "/healthz",
    healthcheckTimeout: 120,
    preDeploy: "npm run db:migrate",
    replicas: { ams: 1 },
  });

  return project("Quant’s Trade", {
    variables: { managed: false },
    resources: [app],
  });
});
