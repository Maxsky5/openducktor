import type { AppServices } from "./app-services";
import { createAppServices } from "./create-app-services";

// Start the saved-host request before the routes load.
const services = createAppServices();

export const appServicesForRoot = (): AppServices => services;
