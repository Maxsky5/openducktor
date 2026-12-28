import { createAppServices } from "./create-app-services";

// Start the saved-host request before the routes load.
export const appServices = createAppServices();
