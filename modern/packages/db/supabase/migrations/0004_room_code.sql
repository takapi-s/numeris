-- 6 桁ルームコード
-- Figma のデザインに合わせ、部屋の識別子を UUID から 6 桁コードに変える。
-- 既存の public_id（UUID）は残し、URL の後方互換を保つ。
--
-- 文字集合: 0/O と 1/I/L の混同を避けるため 0・1・I・L・O を除いた 31 文字
--   23456789ABCDEFGHJKMNPQRSTUVWXYZ
-- 31^6 = 887,503,681 通り。

alter table "public"."rooms" add column if not exists "code" text;

-- コード生成関数（バックフィル用。新規作成はアプリ側で生成する）
create or replace function public.numeris_random_room_code()
returns text
language plpgsql
volatile
as $$
declare
  alphabet text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  result text := '';
  i int;
begin
  for i in 1..6 loop
    result := result || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
  end loop;
  return result;
end;
$$;

-- 既存行のバックフィル（衝突したら再生成する）
do $$
declare
  target record;
  candidate text;
  attempts int;
begin
  for target in select id from public.rooms where code is null loop
    attempts := 0;
    loop
      candidate := public.numeris_random_room_code();
      exit when not exists (select 1 from public.rooms where code = candidate);
      attempts := attempts + 1;
      if attempts >= 100 then
        raise exception 'failed to allocate a unique room code for room %', target.id;
      end if;
    end loop;
    update public.rooms set code = candidate where id = target.id;
  end loop;
end;
$$;

-- 一意制約。NULL は重複可能だが、バックフィル後に NOT NULL にする。
create unique index if not exists "rooms_code_uidx" on "public"."rooms" ("code");

alter table "public"."rooms" alter column "code" set not null;

-- 形式チェック（小文字や除外文字を弾く）
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'rooms_code_format_chk') then
    alter table "public"."rooms"
      add constraint "rooms_code_format_chk"
      check ("code" ~ '^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$');
  end if;
end;
$$;
