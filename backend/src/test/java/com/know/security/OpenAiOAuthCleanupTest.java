package com.know.security;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

class OpenAiOAuthCleanupTest {
  @Test
  void prunesExpiredInvalidatedAndAbandonedPendingStateWithoutTouchingActiveOrInFlightRows() {
    DriverManagerDataSource dataSource = new DriverManagerDataSource(
        "jdbc:h2:mem:openai_oauth_cleanup;MODE=PostgreSQL;DB_CLOSE_DELAY=-1", "sa", "");
    JdbcTemplate jdbc = new JdbcTemplate(dataSource);
    jdbc.execute("create table oauth2_registered_client (id varchar(100) primary key, client_id varchar(100) not null)");
    jdbc.execute("create table oauth2_authorization (id varchar(100) primary key, registered_client_id varchar(100) not null, "
        + "principal_name varchar(200) not null, state varchar(500), "
        + "refresh_token_expires_at timestamp with time zone, refresh_token_metadata text, "
        + "access_token_expires_at timestamp with time zone, access_token_metadata text, "
        + "authorization_code_expires_at timestamp with time zone, "
        + "created_at timestamp with time zone not null default now())");
    jdbc.execute("create table oauth2_authorization_consent (registered_client_id varchar(100) not null, "
        + "principal_name varchar(200) not null, authorities varchar(1000) not null, "
        + "primary key (registered_client_id, principal_name))");
    jdbc.execute("create table oauth2_refresh_token_history (consumed_at timestamp with time zone not null)");
    jdbc.update("insert into oauth2_registered_client(id,client_id) values('registered-plugin','plugin-client')");
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    String validMeta = "{\"metadata.token.invalidated\":false}";
    String invalidatedMeta = "{\"metadata.token.invalidated\":true}";

    jdbc.update("insert into oauth2_authorization values(?,?,?,?,?,?,?,?,?,?)", "expired-grant",
        "registered-plugin", "expired-user", null, now.minusDays(1), validMeta, null, null, null, now.minusDays(31));
    jdbc.update("insert into oauth2_authorization values(?,?,?,?,?,?,?,?,?,?)", "active-grant",
        "registered-plugin", "active-user", null, now.plusDays(1), validMeta, now.plusMinutes(10), validMeta, null, now.minusDays(1));
    jdbc.update("insert into oauth2_authorization values(?,?,?,?,?,?,?,?,?,?)", "revoked-grant",
        "registered-plugin", "revoked-user", null, now.plusDays(10), invalidatedMeta, now.plusMinutes(10), invalidatedMeta, null, now.minusDays(1));
    jdbc.update("insert into oauth2_authorization values(?,?,?,?,?,?,?,?,?,?)", "access-only-revoked-grant",
        "registered-plugin", "refreshable-user", null, now.plusDays(10), validMeta, now.plusMinutes(10), invalidatedMeta, null, now.minusDays(1));
    jdbc.update("insert into oauth2_authorization values(?,?,?,?,?,?,?,?,?,?)", "abandoned-pending",
        "registered-plugin", "abandoned-user", "stale-state", null, null, null, null, null, now.minusHours(2));
    jdbc.update("insert into oauth2_authorization values(?,?,?,?,?,?,?,?,?,?)", "in-flight-pending",
        "registered-plugin", "in-flight-user", "fresh-state", null, null, null, null, null, now.minusMinutes(5));

    jdbc.update("insert into oauth2_authorization_consent values('registered-plugin','expired-user','notes')");
    jdbc.update("insert into oauth2_authorization_consent values('registered-plugin','active-user','notes')");
    jdbc.update("insert into oauth2_authorization_consent values('registered-plugin','revoked-user','notes')");
    jdbc.update("insert into oauth2_authorization_consent values('registered-plugin','refreshable-user','notes')");
    jdbc.update("insert into oauth2_authorization_consent values('registered-plugin','orphan-user','notes')");

    new OpenAiOAuthCleanup(jdbc, "plugin-client").removeExpiredState();

    assertEquals(0, jdbc.queryForObject("select count(*) from oauth2_authorization where id='expired-grant'", Integer.class));
    assertEquals(1, jdbc.queryForObject("select count(*) from oauth2_authorization where id='active-grant'", Integer.class));
    assertEquals(0, jdbc.queryForObject("select count(*) from oauth2_authorization where id='revoked-grant'", Integer.class));
    assertEquals(1, jdbc.queryForObject("select count(*) from oauth2_authorization where id='access-only-revoked-grant'", Integer.class));
    assertEquals(0, jdbc.queryForObject("select count(*) from oauth2_authorization where id='abandoned-pending'", Integer.class));
    assertEquals(1, jdbc.queryForObject("select count(*) from oauth2_authorization where id='in-flight-pending'", Integer.class));

    assertEquals(0, jdbc.queryForObject("select count(*) from oauth2_authorization_consent where principal_name='expired-user'", Integer.class));
    assertEquals(1, jdbc.queryForObject("select count(*) from oauth2_authorization_consent where principal_name='active-user'", Integer.class));
    assertEquals(0, jdbc.queryForObject("select count(*) from oauth2_authorization_consent where principal_name='revoked-user'", Integer.class));
    assertEquals(1, jdbc.queryForObject("select count(*) from oauth2_authorization_consent where principal_name='refreshable-user'", Integer.class));
    assertEquals(0, jdbc.queryForObject("select count(*) from oauth2_authorization_consent where principal_name='orphan-user'", Integer.class));
  }
}
