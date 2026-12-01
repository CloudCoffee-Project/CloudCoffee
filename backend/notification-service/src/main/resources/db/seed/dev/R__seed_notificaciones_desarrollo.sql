-- INT2-57: dispositivos ficticios de varios usuarios (Cliente A y Cliente B).
-- Solo se cargan con el perfil `dev`; nunca contienen tokens reales de producción.
MERGE INTO notification_device_token t
USING (VALUES
    ('dddd1111-1111-4111-8111-000000000001', 'dev-fcm-cliente-a-android', '7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b01', '66666666-6666-4666-8666-666666666601', 'ANDROID', 'FCM'),
    ('dddd1111-1111-4111-8111-000000000002', 'dev-apns-cliente-b-ios',    '7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b02', '66666666-6666-4666-8666-666666666608', 'IOS',     'APNS')
) AS s (id, token, token_hash, user_id, platform, token_type)
ON t.token_hash = s.token_hash
WHEN NOT MATCHED THEN
    INSERT (id, token, token_hash, user_id, platform, token_type, created_at, updated_at)
    VALUES (CAST(s.id AS UUID), s.token, s.token_hash, CAST(s.user_id AS UUID), s.platform, s.token_type, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
