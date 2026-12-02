UPDATE `workflow_drafts`
SET `document_json` = json_set(
	`document_json`,
	'$.definition.steps',
	json((
		SELECT json_group_array(json_remove(`step`.`value`, '$.displayRules'))
		FROM json_each(`workflow_drafts`.`document_json`, '$.definition.steps') AS `step`
	))
)
WHERE EXISTS (
	SELECT 1 FROM json_each(`workflow_drafts`.`document_json`, '$.definition.steps') AS `step`
	WHERE json_type(`step`.`value`, '$.displayRules') IS NOT NULL
);--> statement-breakpoint
UPDATE `workflow_versions`
SET `document_json` = json_set(
	`document_json`,
	'$.definition.steps',
	json((
		SELECT json_group_array(json_remove(`step`.`value`, '$.displayRules'))
		FROM json_each(`workflow_versions`.`document_json`, '$.definition.steps') AS `step`
	))
)
WHERE EXISTS (
	SELECT 1 FROM json_each(`workflow_versions`.`document_json`, '$.definition.steps') AS `step`
	WHERE json_type(`step`.`value`, '$.displayRules') IS NOT NULL
);
