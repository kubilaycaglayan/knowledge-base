package com.know.api;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.mockito.ArgumentMatchers;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.web.server.ResponseStatusException;

class OpenAiConnectionControllerTest {
  @Test
  void endingBrowserSessionInvalidatesTheExistingSessionWithoutCreatingOne() {
    var request = new org.springframework.mock.web.MockHttpServletRequest();
    var response = new org.springframework.mock.web.MockHttpServletResponse();
    var session = (org.springframework.mock.web.MockHttpSession) request.getSession();
    var controller = new OpenAiConnectionController(mock(JdbcTemplate.class), true);
    assertEquals(204, controller.endBrowserSession(request, response).getStatusCode().value());
    assertTrue(session.isInvalid());
    assertEquals(204, controller.endBrowserSession(request, response).getStatusCode().value());
    assertNull(request.getSession(false));
  }
  @Test
  void statusReportsOAuthFeatureAvailability() {
    var enabled = new OpenAiConnectionController(mock(JdbcTemplate.class), true);
    var disabled = new OpenAiConnectionController(mock(JdbcTemplate.class), false);

    assertTrue(enabled.status().enabled());
    assertFalse(disabled.status().enabled());
  }

  @Test
  void labelsAreTrimmedAndUpdatesAreScopedToTheOwner() {
    JdbcTemplate jdbc = mock(JdbcTemplate.class);
    when(jdbc.update(anyString(), any(), any(), any())).thenReturn(1);
    var controller = new OpenAiConnectionController(jdbc, true);
    controller.label(new TestingAuthenticationToken("owner-1", ""), "grant-1",
        new OpenAiConnectionController.LabelRequest("  Work account  "));
    verify(jdbc).update(contains("where id=? and principal_name=?"), eq("Work account"), eq("grant-1"), eq("owner-1"));
    assertThrows(ResponseStatusException.class, () -> controller.label(new TestingAuthenticationToken("owner-1", ""), "grant-1",
        new OpenAiConnectionController.LabelRequest("a".repeat(101))));
  }

  @Test
  void labelsCannotModifyAnotherUsersConnection() {
    JdbcTemplate jdbc = mock(JdbcTemplate.class);
    when(jdbc.update(anyString(), any(), any(), any())).thenReturn(0);
    var controller = new OpenAiConnectionController(jdbc, true);
    var error = assertThrows(ResponseStatusException.class, () -> controller.label(new TestingAuthenticationToken("owner-1", ""), "foreign",
        new OpenAiConnectionController.LabelRequest("Other")));
    assertEquals(404, error.getStatusCode().value());
  }

  @Test
  void listMapsCommaDelimitedStoredScopesToApprovedAccessLabels() throws Exception {
    JdbcTemplate jdbc = mock(JdbcTemplate.class);
    when(jdbc.query(anyString(), ArgumentMatchers.<RowMapper<OpenAiConnectionController.Connection>>any(),
        eq("owner-1"))).thenAnswer(invocation -> {
          var row = mock(java.sql.ResultSet.class);
          Instant expiry = Instant.now();
          when(row.getString(1)).thenReturn(UUID.randomUUID().toString());
          when(row.getString(2)).thenReturn("Recall Personal Knowledge Base");
          when(row.getString(3)).thenReturn("kb:notes:read,kb:logs:read");
          when(row.getTimestamp(4)).thenReturn(java.sql.Timestamp.from(expiry));
          @SuppressWarnings("unchecked") RowMapper<OpenAiConnectionController.Connection> mapper =
              invocation.getArgument(1);
          return List.of(mapper.mapRow(row, 0));
        });
    var controller = new OpenAiConnectionController(jdbc, true);

    var result = controller.list(new TestingAuthenticationToken("owner-1", ""));

    assertEquals(List.of("kb:notes:read,kb:logs:read"), result.stream()
        .map(OpenAiConnectionController.Connection::scopes).toList());
    assertEquals(List.of("Notes", "Logs"), result.get(0).scopeLabels());
    verify(jdbc).query(contains("where a.principal_name=?"),
        ArgumentMatchers.<RowMapper<OpenAiConnectionController.Connection>>any(), eq("owner-1"));
  }

  @Test
  void revokeDeletesOnlyTheAuthenticatedUsersGrant() {
    JdbcTemplate jdbc = mock(JdbcTemplate.class);
    UUID grantId = UUID.randomUUID();
    when(jdbc.query(contains("select registered_client_id"),
        ArgumentMatchers.<RowMapper<String>>any(), eq(grantId.toString()), eq("owner-1")))
        .thenReturn(List.of("registered-client-1"));
    when(jdbc.update(anyString(), eq(grantId.toString()), eq("owner-1"))).thenReturn(1);
    var controller = new OpenAiConnectionController(jdbc, true);

    controller.revoke(new TestingAuthenticationToken("owner-1", ""), grantId.toString());

    verify(jdbc).update(contains("where id=? and principal_name=?"),
        eq(grantId.toString()), eq("owner-1"));
    verify(jdbc).update(contains("delete from oauth2_authorization_consent"),
        eq("registered-client-1"), eq("owner-1"));
  }

  @Test
  void revokeHidesUnknownOrForeignGrantsAsNotFound() {
    JdbcTemplate jdbc = mock(JdbcTemplate.class);
    when(jdbc.query(anyString(), ArgumentMatchers.<RowMapper<String>>any(), any(), any()))
        .thenReturn(List.of());
    var controller = new OpenAiConnectionController(jdbc, true);

    var error = assertThrows(ResponseStatusException.class,
        () -> controller.revoke(new TestingAuthenticationToken("owner-1", ""), UUID.randomUUID().toString()));

    assertEquals(404, error.getStatusCode().value());
  }

  @Test
  void listAndLabelExcludeRevokedGrantsWhileKeepingGrantsWithActiveRefreshTokens() {
    var dataSource =
        new org.springframework.jdbc.datasource.DriverManagerDataSource(
            "jdbc:h2:mem:openai_connections_revoked;MODE=PostgreSQL;DB_CLOSE_DELAY=-1", "sa", "");
    JdbcTemplate jdbc = new JdbcTemplate(dataSource);
    jdbc.execute(
        "create table oauth2_registered_client (id varchar(100) primary key, client_name varchar(200) not null)");
    jdbc.execute(
        "create table oauth2_authorization (id varchar(100) primary key, registered_client_id varchar(100) not null, "
            + "principal_name varchar(200) not null, authorized_scopes varchar(1000), "
            + "access_token_expires_at timestamp with time zone, access_token_metadata text, "
            + "refresh_token_expires_at timestamp with time zone, refresh_token_metadata text, "
            + "connection_label varchar(100))");
    jdbc.update(
        "insert into oauth2_registered_client(id, client_name) values('client-1', 'Recall Personal Knowledge Base')");

    UUID activeId = UUID.randomUUID();
    UUID revokedRefreshId = UUID.randomUUID();
    UUID accessOnlyRevokedId = UUID.randomUUID();
    UUID noRefreshRevokedId = UUID.randomUUID();
    var future = java.time.OffsetDateTime.now(java.time.ZoneOffset.UTC).plusDays(15);
    String validMeta = "{\"metadata.token.invalidated\":false}";
    String invalidatedMeta = "{\"metadata.token.invalidated\":true}";

    jdbc.update(
        "insert into oauth2_authorization values(?,?,?,?,?,?,?,?,?)",
        activeId.toString(), "client-1", "owner-1", "kb:notes:read",
        future, validMeta, future, validMeta, null);
    jdbc.update(
        "insert into oauth2_authorization values(?,?,?,?,?,?,?,?,?)",
        revokedRefreshId.toString(), "client-1", "owner-1", "kb:notes:read",
        future, invalidatedMeta, future, invalidatedMeta, "Old scanner");
    jdbc.update(
        "insert into oauth2_authorization values(?,?,?,?,?,?,?,?,?)",
        accessOnlyRevokedId.toString(), "client-1", "owner-1", "kb:logs:read",
        future, invalidatedMeta, future, validMeta, null);
    jdbc.update(
        "insert into oauth2_authorization values(?,?,?,?,?,?,?,?,?)",
        noRefreshRevokedId.toString(), "client-1", "owner-1", "kb:logs:read",
        future, invalidatedMeta, null, null, null);

    var controller = new OpenAiConnectionController(jdbc, true);
    var auth = new TestingAuthenticationToken("owner-1", "");

    List<UUID> listedIds = controller.list(auth).stream().map(OpenAiConnectionController.Connection::id).toList();
    assertEquals(2, listedIds.size());
    assertTrue(listedIds.contains(activeId));
    assertTrue(listedIds.contains(accessOnlyRevokedId));
    assertFalse(listedIds.contains(revokedRefreshId));
    assertFalse(listedIds.contains(noRefreshRevokedId));

    assertEquals(
        404,
        assertThrows(
                ResponseStatusException.class,
                () -> controller.label(auth, revokedRefreshId.toString(), new OpenAiConnectionController.LabelRequest("Renamed")))
            .getStatusCode()
            .value());
    assertEquals(
        404,
        assertThrows(
                ResponseStatusException.class,
                () -> controller.label(auth, noRefreshRevokedId.toString(), new OpenAiConnectionController.LabelRequest("Renamed")))
            .getStatusCode()
            .value());
    controller.label(auth, activeId.toString(), new OpenAiConnectionController.LabelRequest("Active ChatGPT"));
    controller.label(auth, accessOnlyRevokedId.toString(), new OpenAiConnectionController.LabelRequest("Refreshable"));
  }
}
