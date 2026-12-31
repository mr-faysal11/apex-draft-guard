-- Draft Guard 0.9.0 - database objects
-- Run in the parsing schema of the APEX application (Oracle Database 19c+, APEX 24.1+).
set define off

create table draft_guard_drafts (
    id          number generated always as identity,
    app_id      number                         not null,
    page_id     number                         not null,
    app_user    varchar2(255 char)             not null,
    record_key  varchar2(400 char)             not null,
    draft_data  clob                           not null,
    updated_on  timestamp with local time zone default systimestamp not null,
    expires_on  timestamp with local time zone not null,
    constraint draft_guard_drafts_pk primary key (id),
    constraint draft_guard_drafts_uk unique (app_user, app_id, page_id, record_key),
    constraint draft_guard_drafts_json check (draft_data is json)
)
/
create index draft_guard_drafts_ix on draft_guard_drafts (expires_on)
/

create or replace package draft_guard authid definer as

    -- Plug-in callbacks
    function render (
        p_dynamic_action in apex_plugin.t_dynamic_action,
        p_plugin         in apex_plugin.t_plugin )
        return apex_plugin.t_dynamic_action_render_result;

    function ajax (
        p_dynamic_action in apex_plugin.t_dynamic_action,
        p_plugin         in apex_plugin.t_plugin )
        return apex_plugin.t_dynamic_action_ajax_result;

    -- Call from a page process placed BEFORE the form's DML process.
    -- p_record_key: value of the Record Key Item. For several key items join
    -- the values with a colon, in the order used in the plug-in attribute.
    procedure clear_draft (
        p_record_key in varchar2 default null,
        p_page_id    in number   default null );

    -- Deletes every expired draft. Also runs by itself each time a draft is saved.
    procedure purge;

end draft_guard;
/

create or replace package body draft_guard as

    c_new_record constant varchar2(10) := '~NEW~';
    c_max_length constant pls_integer  := 2000000;

    function normalize_key ( p_key in varchar2 ) return varchar2 is
    begin
        -- Empty, or only separators: a record that does not exist yet
        if replace(p_key, ':') is null then
            return c_new_record;
        end if;
        if length(p_key) > 400 then
            raise_application_error(-20001, 'Draft Guard: record key is longer than 400 characters.');
        end if;
        return p_key;
    end normalize_key;

    procedure delete_draft ( p_page_id in number, p_key in varchar2 ) is
        l_app_id number        := apex_application.g_flow_id;
        l_user   varchar2(255) := apex_application.g_user;
        l_key    varchar2(400 char) := normalize_key(p_key);
    begin
        delete from draft_guard_drafts
         where app_user   = l_user
           and app_id     = l_app_id
           and page_id    = p_page_id
           and record_key = l_key;
    end delete_draft;

    procedure save_draft ( p_key in varchar2, p_data in clob, p_days in number ) is
        l_app_id  number        := apex_application.g_flow_id;
        l_page_id number        := apex_application.g_flow_step_id;
        l_user    varchar2(255) := apex_application.g_user;
        l_key     varchar2(400 char) := normalize_key(p_key);

        function update_draft return boolean is
        begin
            update draft_guard_drafts
               set draft_data = p_data,
                   updated_on = systimestamp,
                   expires_on = systimestamp + numtodsinterval(p_days, 'DAY')
             where app_user   = l_user
               and app_id     = l_app_id
               and page_id    = l_page_id
               and record_key = l_key;
            return sql%rowcount > 0;
        end update_draft;
    begin
        if p_data is null or dbms_lob.getlength(p_data) > c_max_length then
            raise_application_error(-20002, 'Draft Guard: draft is empty or too large.');
        end if;

        if not update_draft then
            begin
                insert into draft_guard_drafts
                    ( app_id, page_id, app_user, record_key, draft_data, expires_on )
                values
                    ( l_app_id, l_page_id, l_user, l_key, p_data,
                      systimestamp + numtodsinterval(p_days, 'DAY') );
            exception
                when dup_val_on_index then      -- same form saved from a second tab
                    if not update_draft then
                        raise;
                    end if;
            end;
        end if;
    end save_draft;

    procedure purge is
    begin
        delete from draft_guard_drafts where expires_on < systimestamp;
    end purge;

    procedure clear_draft (
        p_record_key in varchar2 default null,
        p_page_id    in number   default null ) is
    begin
        delete_draft(
            p_page_id => nvl(p_page_id, apex_application.g_flow_step_id),
            p_key     => p_record_key );
    end clear_draft;

    function render (
        p_dynamic_action in apex_plugin.t_dynamic_action,
        p_plugin         in apex_plugin.t_plugin )
        return apex_plugin.t_dynamic_action_render_result
    is
        l_result apex_plugin.t_dynamic_action_render_result;
    begin
        -- Unauthenticated visitors share one user name, so they never get drafts
        if apex_authentication.is_public_user then
            l_result.javascript_function := 'function(){}';
            return l_result;
        end if;

        l_result.javascript_function := 'function(){ window.draftGuard.init(this.action); }';
        l_result.ajax_identifier     := apex_plugin.get_ajax_identifier;
        l_result.attribute_01        := p_dynamic_action.attribute_01;  -- interval, seconds
        l_result.attribute_02        := p_dynamic_action.attribute_02;  -- record key items
        l_result.attribute_03        := p_dynamic_action.attribute_03;  -- excluded items
        l_result.attribute_05        := p_dynamic_action.attribute_05;  -- show status
        return l_result;
    end render;

    function ajax (
        p_dynamic_action in apex_plugin.t_dynamic_action,
        p_plugin         in apex_plugin.t_plugin )
        return apex_plugin.t_dynamic_action_ajax_result
    is
        l_result  apex_plugin.t_dynamic_action_ajax_result;
        l_action  varchar2(30)    := apex_application.g_x01;
        l_key     varchar2(32767) := apex_application.g_x02;
        l_days    number          := greatest(1, nvl(to_number(p_dynamic_action.attribute_04), 7));
        l_app_id  number          := apex_application.g_flow_id;
        l_page_id number          := apex_application.g_flow_step_id;
        l_user    varchar2(255)   := apex_application.g_user;
        l_data    clob;
        l_saved   varchar2(30);
    begin
        if apex_authentication.is_public_user then
            raise_application_error(-20003, 'Draft Guard: sign-in required.');
        end if;

        if l_action = 'SAVE' then
            save_draft( p_key => l_key, p_data => apex_application.g_clob_01, p_days => l_days );
            purge;

        elsif l_action = 'DISCARD' then
            delete_draft( p_page_id => l_page_id, p_key => l_key );

        elsif l_action = 'CHECK' then
            l_key := normalize_key(l_key);
            begin
                select draft_data,
                       to_char(sys_extract_utc(updated_on), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                  into l_data, l_saved
                  from draft_guard_drafts
                 where app_user   = l_user
                   and app_id     = l_app_id
                   and page_id    = l_page_id
                   and record_key = l_key
                   and expires_on > systimestamp;
            exception
                when no_data_found then null;
            end;

        else
            raise_application_error(-20004, 'Draft Guard: unknown action.');
        end if;

        apex_json.open_object;
        apex_json.write('ok', true);
        if l_saved is not null then
            apex_json.write('savedAt', l_saved);
            apex_json.write('data', l_data);
        end if;
        apex_json.close_object;
        return l_result;
    end ajax;

end draft_guard;
/
show errors package draft_guard
show errors package body draft_guard
