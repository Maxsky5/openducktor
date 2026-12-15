ALTER TABLE "runtime_profiles" ADD COLUMN "disabled_models_json" text DEFAULT '[]' NOT NULL
  CONSTRAINT "chk_runtime_profiles_disabled_models_json" CHECK (
    json_valid("disabled_models_json") AND json_type("disabled_models_json") = 'array'
  );
