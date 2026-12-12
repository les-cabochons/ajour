Feature: Source items
  A parent outside the backlog shows as a source item and opens in its source tool. A parent in the backlog opens in Ajour.

  Background:
    Given I have a backlog view fixture
    When I open the Backlog workspace

  Scenario: A parent outside the backlog opens in its source tool
    Given the Backlog parent is synced under a parent outside the backlog
    When I open the Backlog parent page
    And I refresh from the item freshness control
    Then the item page shows its parent "Undo a cell edit" as a source item of "Maya Chen"
    And hovering the parent says "Open in Example · Maya Chen"
    And clicking the parent opens "https://example.test/items/7" in a new window

  Scenario: A parent in the backlog opens in Ajour until it goes missing from sync
    When I open the Backlog subitem page
    Then its parent "Backlog parent" opens in Ajour
    Given the Backlog parent was archived as missing from sync
    When I open the Backlog subitem page
    Then its parent "Backlog parent" opens "https://example.test/items/42" in a new window
