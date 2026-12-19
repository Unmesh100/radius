#pragma mark - Rendering: Rows (section-specific panes)

- (NSMenu*)settingsSubmenuForOptions:(NSArray*)options {
  NSMenu* menu = [[NSMenu alloc] init]; menu.autoenablesItems = NO;
  for (NSDictionary* option in options) {
    if ([option[@"separatorBefore"] boolValue] && menu.numberOfItems) [menu addItem:NSMenuItem.separatorItem];
    NSMenuItem* item = [[NSMenuItem alloc] initWithTitle:NativeString(option[@"label"],@"") action:@selector(performNativeRowAction:) keyEquivalent:@""];
    item.target = self; item.enabled = ![option[@"disabled"] boolValue]; item.toolTip = NativeString(option[@"description"],@"");
    item.image = [self settingsMenuIconImageForOption:option label:item.title];
    item.state = [option[@"selected"] boolValue] ? NSControlStateValueOn : NSControlStateValueOff;
    objc_setAssociatedObject(item,kActionPayloadKey,ActionPayloadForRow(option),OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    if (NativeArray(option[@"children"]).count) item.submenu = [self settingsSubmenuForOptions:option[@"children"]];
    [menu addItem:item];
  }
  return menu;
}

- (void)renderDiaPrivacyPane:(NSDictionary*)pane {
  NSArray* rows = NativeArray(pane[@"rows"]) ?: @[];
  BOOL blockingEnabled = [RowWithId(rows, @"enable-content-blocking")[@"checkboxValue"] boolValue];
  NSMutableArray* presentationRows = [NSMutableArray array];
  for (NSDictionary* row in rows) {
    NSMutableDictionary* presented = [row mutableCopy];
    if ([@[ @"block-ads", @"block-trackers", @"block-cookie-banners" ] containsObject:row[@"id"]]) {
      presented[@"enabled"] = @(blockingEnabled);
    }
    [presentationRows addObject:presented];
  }
  NSMutableDictionary* presentation = [pane mutableCopy];
  presentation[@"rows"] = presentationRows;
  [self renderRowsPane:presentation];
}

- (void)renderRowsPane:(NSDictionary*)pane {
  NSArray* rows = [pane[@"rows"] isKindOfClass:[NSArray class]] ? pane[@"rows"] : @[];
  CGFloat width = self.paneContainer.bounds.size.width;
  CGFloat sidePadding = RadiusSettingsPageInset;
  CGFloat contentWidth = width - (sidePadding * 2.0);
  CGFloat rowHeight = RadiusSettingsRowHeight;
  // Captioned rows have a label and at least one line of description.
  CGFloat captionedRowHeight = RadiusSettingsCaptionedRowHeight;
  CGFloat cardPaddingH = RadiusSettingsGroupInset;
  CGFloat innerWidth = contentWidth - (cardPaddingH * 2.0);
  CGFloat (^segmentWidthForRow)(NSDictionary*) = ^CGFloat(NSDictionary* row) {
    NSUInteger count = SegmentOptionsForRow(row).count;
    if ([row[@"segmentControlWidth"] doubleValue] > 6 && count) return ([row[@"segmentControlWidth"] doubleValue]-6)/count;
    CGFloat segmentWidth = count == 3 ? (212.0-6)/3 : 64.0;
    for (NSDictionary* option in SegmentOptionsForRow(row)) {
      NSString* segmentLabel = NativeString(DictionaryValue(option, @"label"), @"");
      CGSize size = [segmentLabel sizeWithAttributes:@{NSFontAttributeName : [NSFont systemFontOfSize:13]}];
      segmentWidth = MAX(segmentWidth, ceil(size.width) + 24.0);
    }
    return segmentWidth;
  };
  CGFloat (^textWidthForRow)(NSDictionary*) = ^CGFloat(NSDictionary* row) {
    if ([row[@"kind"] isEqual:@"selection"]) {
      return [RadiusSettingsImportChoiceRow textWidthForRowWidth:contentWidth];
    }
    CGFloat iconInset = NativeString(row[@"leadingIcon"], @"").length ? 38 : 0;
    if ([row[@"checkboxValue"] isKindOfClass:NSNumber.class] || [row[@"toggleValue"] isKindOfClass:NSNumber.class]) {
      CGFloat accessories = MenuOptionsForRow(row).count ? 140 : 0;
      if (NativeString(row[@"shortcutCommandId"],@"").length) accessories += 100;
      return MAX(1,innerWidth - 60.0 - iconInset - accessories);
    }
    CGFloat available = innerWidth - iconInset;
    if ([@[@"loading", @"success"] containsObject:row[@"statusAccessory"]] || [row[@"reserveStatusAccessory"] boolValue]) available -= 24;
    if ([@[@"input", @"slider", @"stepper"] containsObject:row[@"kind"]]) available -= 230;
    NSUInteger segmentCount = SegmentOptionsForRow(row).count;
    if (segmentCount > 0) available -= segmentWidthForRow(row) * segmentCount + 26.0;
    if (MenuOptionsForRow(row).count > 0) available -= MIN(210.0, MAX(132.0, innerWidth * 0.48)) + 20.0;
    NSString* button = NativeString(row[@"buttonLabel"], @"");
    if (button.length > 0) {
      NSButton* measurement = [self makeButton:button action:@selector(performNativeRowAction:)];
      available -= MAX(80.0, measurement.frame.size.width + 12.0) + 20.0;
    }
    if (NativeString(row[@"value"], @"").length > 0 && segmentCount == 0 && MenuOptionsForRow(row).count == 0) {
      available = MIN(available, innerWidth * 0.5);
    }
    return MAX(1.0, available);
  };
  CGFloat (^captionHeightForRow)(NSDictionary*) = ^CGFloat(NSDictionary* row) {
    if ([row[@"kind"] isEqual:@"selection"]) {
      return [RadiusSettingsImportChoiceRow detailHeightForText:RadiusSettingsCaption(row) rowWidth:contentWidth];
    }
    NSTextField* measurement = [NSTextField wrappingLabelWithString:RadiusSettingsCaption(row)];
    measurement.font = [NSFont systemFontOfSize:12];
    return MAX(15.0, ceil([measurement.cell cellSizeForBounds:NSMakeRect(0, 0, textWidthForRow(row), CGFLOAT_MAX)].height));
  };
  CGFloat (^heightForRow)(NSDictionary*) = ^CGFloat(NSDictionary* row) {
    if ([row[@"id"] isEqual:@"sidebar-position"]) return 106;
    if ([row[@"kind"] isEqual:@"illustration"]) return 174;
    if ([row[@"kind"] isEqual:@"editor"]) return 196;
    if ([row[@"kind"] isEqual:@"note"]) {
      NSTextField* measurement = RadiusSettingsNote(NativeString(row[@"label"], @""), NSZeroRect);
      return ceil([measurement.cell cellSizeForBounds:NSMakeRect(0,0,innerWidth,CGFLOAT_MAX)].height) + 20;
    }
    CGFloat height = RadiusSettingsCaption(row).length > 0 ? captionedRowHeight + captionHeightForRow(row) - 15.0 : ([row[@"compact"] boolValue] ? 40 : rowHeight);
    if (SegmentOptionsForRow(row).count) height = MAX(height, 52);
    return height;
  };

  // Group rows by section headers
  NSMutableArray<NSDictionary*>* sections = [NSMutableArray array];
  NSMutableDictionary* currentSection = nil;

  for (NSDictionary* row in rows) {
    NSString* kind = NativeString(row[@"kind"], @"info");
    if ([kind isEqualToString:@"section-header"]) {
      currentSection = [@{
        @"title" : NativeString(row[@"label"], @""),
        @"rows" : [NSMutableArray array],
        @"plain" : @([row[@"sectionStyle"] isEqual:@"plain"]),
      } mutableCopy];
      [sections addObject:currentSection];
    } else if (currentSection) {
      [currentSection[@"rows"] addObject:row];
    } else {
      // Rows before any section header go into an untitled section
      currentSection = [@{
        @"title" : @"",
        @"rows" : [NSMutableArray arrayWithObject:row],
      } mutableCopy];
      [sections addObject:currentSection];
    }
  }

  CGFloat y = RadiusSettingsPageInset;
  if (NativeString(pane[@"introTitle"], @"").length) {
    y = RadiusSettingsIntro(self.paneContainer, pane[@"introTitle"], NativeString(pane[@"introDescription"], @""), NativeString(pane[@"parentPaneId"], NativeString(pane[@"id"], @"about")), NativeString(pane[@"toolbarIcon"], @"gearshape"));
  }

  for (NSDictionary* section in sections) {
    NSString* title = NativeString(section[@"title"], @"");
    NSArray* sectionRows = section[@"rows"];
    if (sectionRows.count == 0) continue;

    // Section header label (left-aligned, above the card)
    if (title.length > 0) {
      if (y > RadiusSettingsPageInset && y != 177) y += RadiusSettingsSectionGap - RadiusSettingsStackGap;
      NSTextField* header = [NSTextField labelWithString:title];
      header.font = [NSFont systemFontOfSize:13];
      header.textColor = [NSColor labelColor];
      header.frame = NSMakeRect(sidePadding + cardPaddingH, y, contentWidth - cardPaddingH * 2, 16.0);
      [self.paneContainer addSubview:header];
      y += 26.0;
    }

    // Calculate card height
    CGFloat cardHeight = 0.0;
    for (NSUInteger i = 0; i < sectionRows.count; i++) {
      cardHeight += heightForRow(sectionRows[i]);
    }

    // Card background (rounded rect, Apple Settings style)
    NSView* card = [section[@"plain"] boolValue]
      ? [[FlippedView alloc] initWithFrame:NSMakeRect(sidePadding,y,contentWidth,cardHeight)]
      : RadiusSettingsGroup(NSMakeRect(sidePadding, y, contentWidth, cardHeight), YES);
    [self.paneContainer addSubview:card];

    // Render rows inside card
    CGFloat rowY = 0.0;

    for (NSUInteger i = 0; i < sectionRows.count; i++) {
      NSDictionary* row = sectionRows[i];
      NSString* kind = NativeString(row[@"kind"], @"info");
      NSString* label = NativeString(row[@"label"], @"");
      NSString* value = NativeString(row[@"value"], @"");
      NSString* buttonLabel = NativeString(row[@"buttonLabel"], @"");
      id checkboxValue = row[@"checkboxValue"];
      id toggleValue = row[@"toggleValue"];
      NSDictionary* actionPayload = ActionPayloadForRow(row);
      NSArray<NSDictionary*>* menuOptions = MenuOptionsForRow(row);
      NSArray<NSDictionary*>* segmentOptions = SegmentOptionsForRow(row);
      NSString* caption = RadiusSettingsCaption(row);
      if ([row[@"id"] isEqual:@"default-download-directory"]) caption = [caption stringByAbbreviatingWithTildeInPath];
      CGFloat thisRowHeight = heightForRow(row);

      // Separator between rows
      if (i > 0) {
        NSView* separator = [[RadiusSettingsDividerView alloc] initWithFrame:NSMakeRect(cardPaddingH, rowY, innerWidth, 0.5)];
        [card addSubview:separator];
      }

      RadiusSettingsRowView* rowView = [[RadiusSettingsRowView alloc]
        initWithFrame:NSMakeRect(0, rowY, contentWidth, thisRowHeight)];
      [card addSubview:rowView];
      if ([row[@"id"] isEqual:@"general-update"]) self.updateRow = rowView;
      // Each row owns its label, description and controls in reading order.
      CGFloat centerY = floor((thisRowHeight - 18.0) / 2.0);
      CGFloat labelY = caption.length > 0 ? 9.0 : centerY;
      NSString* leadingIcon = NativeString(row[@"leadingIcon"], @"");
      CGFloat textPadding = cardPaddingH + (leadingIcon.length ? 38 : 0);
      if (leadingIcon.length) {
        NSRect iconFrame = NSMakeRect(cardPaddingH, (thisRowHeight - 28) / 2, 28, 28);
        if ([leadingIcon isEqual:@"app-icon"]) {
          NSImageView* icon = [[NSImageView alloc]initWithFrame:iconFrame]; icon.image = [NSImage imageNamed:NSImageNameApplicationIcon];
          icon.imageScaling = NSImageScaleProportionallyUpOrDown; [rowView addSubview:icon];
        } else {
          RadiusSettingsIconView* icon = [[RadiusSettingsIconView alloc] initWithFrame:iconFrame paneId:NativeString(pane[@"id"], @"about") symbol:leadingIcon];
          [rowView addSubview:icon];
        }
      }
      NSTextField* captionField = nil;
      if (caption.length > 0) {
        captionField = [NSTextField wrappingLabelWithString:caption];
        captionField.font = [NSFont systemFontOfSize:12];
        captionField.textColor = [NSColor secondaryLabelColor];
        captionField.lineBreakMode = NSLineBreakByWordWrapping;
        CGFloat captionHeight = captionHeightForRow(row);
        // Width is set below once the row's trailing controls are placed.
        captionField.frame = NSMakeRect(textPadding, labelY + 18.0, textWidthForRow(row), captionHeight);
      }

      if ([kind isEqual:@"illustration"]) {
        NSImage* artwork = [[NSImage alloc] initWithContentsOfFile:NativeString(row[@"imagePath"], @"")];
        if (artwork) {
          CGImageRef original = [artwork CGImageForProposedRect:nil context:nil hints:nil];
          if (original && [row[@"id"] isEqual:@"safari-export-guide"]) {
            CGFloat w = CGImageGetWidth(original), h = CGImageGetHeight(original);
            CGImageRef crop = CGImageCreateWithImageInRect(original, CGRectMake(w*.27,h*.52,w*.73,h*.43));
            if (crop) { artwork = [[NSImage alloc] initWithCGImage:crop size:NSZeroSize]; CGImageRelease(crop); }
          }
          NSImageView* illustration = [[NSImageView alloc] initWithFrame:NSInsetRect(rowView.bounds,12,12)];
          illustration.image = artwork; illustration.imageScaling = NSImageScaleProportionallyUpOrDown;
          illustration.accessibilityLabel = label; [rowView addSubview:illustration];
        }
      } else if ([kind isEqual:@"note"]) {
        [rowView addSubview:RadiusSettingsNote(label, NSMakeRect(cardPaddingH, 10, innerWidth, thisRowHeight - 20))];
      } else if ([kind isEqual:@"radio"] || [kind isEqual:@"selection"]) {
        RadiusSettingsChoiceRow* choice = [([kind isEqual:@"selection"] ? RadiusSettingsImportChoiceRow.class : RadiusSettingsChoiceRow.class) buttonWithTitle:label target:self action:@selector(performNativeRowAction:)];
        choice.detail = caption; choice.frame = rowView.bounds;
        if ([kind isEqual:@"selection"]) ((RadiusSettingsImportChoiceRow*)choice).wrapsDetail = YES;
        choice.state = [row[@"selected"] boolValue] ? NSControlStateValueOn : NSControlStateValueOff;
        choice.accessibilityRole = [kind isEqual:@"selection"] ? NSAccessibilityCheckBoxRole : NSAccessibilityRadioButtonRole; choice.accessibilityValue = @([row[@"selected"] boolValue]);
        choice.accessibilityLabel = label; choice.accessibilityHelp = caption;
        choice.enabled = actionPayload != nil && (!row[@"enabled"] || [row[@"enabled"] boolValue]);
        objc_setAssociatedObject(choice,kActionPayloadKey,actionPayload,OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        [rowView addSubview:choice];
      } else if ([kind isEqual:@"editor"]) {
        NSTextField* heading = [self makePrimaryLabel:label]; heading.frame = NSMakeRect(10,10,innerWidth,18); [rowView addSubview:heading];
        RadiusSettingsTextEditor* editor = [[RadiusSettingsTextEditor alloc] initWithFrame:NSMakeRect(10,36,innerWidth,150)];
        editor.editor.string = NativeString(row[@"inputValue"],@""); editor.editor.accessibilityLabel = label;
        editor.editor.delegate = (id<NSTextViewDelegate>)self;
        objc_setAssociatedObject(editor.editor,kActionPayloadKey,actionPayload,OBJC_ASSOCIATION_RETAIN_NONATOMIC); [rowView addSubview:editor];
      } else if ([kind isEqual:@"disclosure"]) {
        RadiusSettingsDisclosureButton* button = [RadiusSettingsDisclosureButton buttonWithTitle:label target:self action:@selector(performNativeRowAction:)];
        button.detail = caption; button.symbol = leadingIcon;
        button.frame = rowView.bounds; button.enabled = actionPayload != nil && (!row[@"enabled"] || [row[@"enabled"] boolValue]);
        button.accessibilityLabel = label; button.accessibilityHelp = caption;
        objc_setAssociatedObject(button, kActionPayloadKey, actionPayload, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        // The disclosure owns the leading artwork and label as one click target.
        for (NSView* view in rowView.subviews.copy) [view removeFromSuperview];
        [rowView addSubview:button];
      } else if ([kind isEqual:@"input"] || [kind isEqual:@"slider"] || [kind isEqual:@"stepper"]) {
        NSTextField* labelField = [self makePrimaryLabel:label];
        labelField.frame = NSMakeRect(textPadding, labelY, textWidthForRow(row), 18);
        [rowView addSubview:labelField]; if (captionField) [rowView addSubview:captionField];
        NSControl* input;
        if ([kind isEqual:@"slider"]) {
          RadiusSettingsSlider* slider = [RadiusSettingsSlider sliderWithValue:[row[@"inputValue"] doubleValue] minValue:[row[@"minimum"] doubleValue] maxValue:row[@"maximum"] ? [row[@"maximum"] doubleValue] : 100 target:self action:@selector(settingsValueChanged:)];
          slider.controlSize = NSControlSizeSmall;
          NSTextField* value = [self makeSecondaryLabel:@""]; value.alignment = NSTextAlignmentRight;
          value.frame = NSMakeRect(contentWidth-cardPaddingH-42,(thisRowHeight-18)/2,42,18); [rowView addSubview:value];
          slider.valueLabel = value; slider.valueSuffix = NativeString(row[@"valueSuffix"],@""); slider.valuePrecision = [row[@"valuePrecision"] integerValue]; [slider updateValueLabel]; input = slider;
        } else if ([kind isEqual:@"stepper"]) {
          RadiusSettingsValueStepper* stepper = [[RadiusSettingsValueStepper alloc] initWithFrame:NSZeroRect];
          stepper.minimum = [row[@"minimum"] doubleValue]; stepper.maximum = row[@"maximum"] ? [row[@"maximum"] doubleValue] : 100;
          stepper.step = row[@"step"] ? MAX(0.001,[row[@"step"] doubleValue]) : 1;
          stepper.valueSuffix = NativeString(row[@"valueSuffix"],@""); stepper.valuePrecision = [row[@"valuePrecision"] integerValue];
          stepper.doubleValue = [row[@"inputValue"] doubleValue]; stepper.target = self; stepper.action = @selector(settingsValueChanged:); input = stepper;
        } else {
          RadiusSettingsTextField* field = [[RadiusSettingsTextField alloc] initWithFrame:NSZeroRect];
          field.stringValue = NativeString(row[@"inputValue"], @"");
          field.placeholderString = NativeString(row[@"placeholder"], @"");
          field.target = self; field.action = @selector(settingsValueChanged:); input = field;
        }
        input.frame = NSMakeRect(contentWidth - cardPaddingH - 220, (thisRowHeight - 32) / 2, 220, 32);
        if ([kind isEqual:@"slider"]) input.frame = NSMakeRect(contentWidth-cardPaddingH-212,(thisRowHeight-24)/2,160,24);
        if ([kind isEqual:@"stepper"]) input.frame = NSMakeRect(contentWidth-cardPaddingH-112,(thisRowHeight-28)/2,112,28);
        input.enabled = actionPayload != nil && (!row[@"enabled"] || [row[@"enabled"] boolValue]); input.accessibilityLabel = label;
        objc_setAssociatedObject(input, kActionPayloadKey, actionPayload, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        [rowView addSubview:input];
      } else if (([kind isEqualToString:@"checkbox"] && [checkboxValue isKindOfClass:[NSNumber class]]) || [toggleValue isKindOfClass:[NSNumber class]]) {
        // Checkbox/toggle row: label on left, checkbox on right
        BOOL isChecked = [checkboxValue isKindOfClass:[NSNumber class]]
                           ? [checkboxValue boolValue]
                           : [toggleValue boolValue];

        NSTextField* labelField = [self makePrimaryLabel:label];
        labelField.font = [NSFont systemFontOfSize:13];
        labelField.frame = NSMakeRect(textPadding, labelY, textWidthForRow(row), 18.0);
        [rowView addSubview:labelField];
        if (captionField) [rowView addSubview:captionField];

        NSSwitch* checkbox = [[NSSwitch alloc] initWithFrame:NSZeroRect];
        checkbox.controlSize = [row[@"compact"] boolValue] ? NSControlSizeMini : NSControlSizeSmall;
        [checkbox sizeToFit];
        checkbox.target = self;
        checkbox.action = @selector(performNativeCheckboxAction:);
        checkbox.identifier = [NSString stringWithFormat:@"%@:%@", self.selectedPaneId ?: @"rows", row[@"id"] ?: row[@"label"]];
        checkbox.accessibilityLabel = label;
        checkbox.accessibilityHelp = caption;
        checkbox.enabled = actionPayload != nil && (!row[@"enabled"] || [row[@"enabled"] boolValue]);
        checkbox.state = isChecked ? NSControlStateValueOn : NSControlStateValueOff;
        objc_setAssociatedObject(checkbox, kActionPayloadKey, actionPayload, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        NSSize switchSize = checkbox.frame.size;
        checkbox.frame = NSMakeRect(contentWidth - cardPaddingH - switchSize.width, floor((thisRowHeight - switchSize.height) / 2), switchSize.width, switchSize.height);
        [rowView addSubview:checkbox];
        CGFloat accessoryRight = checkbox.frame.origin.x - 8;
        if (menuOptions.count) {
          RadiusSettingsPopUpButton* popup = [[RadiusSettingsPopUpButton alloc] initWithFrame:NSMakeRect(accessoryRight-132,(thisRowHeight-26)/2,132,26) pullsDown:NO];
          popup.menu = [self settingsSubmenuForOptions:menuOptions]; popup.target = self; popup.action = @selector(settingsPopupSelectionChanged:);
          popup.accessibilityLabel = [label stringByAppendingString:@" options"]; popup.font = [NSFont systemFontOfSize:13];
          for (NSMenuItem* item in popup.itemArray) if (item.state == NSControlStateValueOn) { [popup selectItem:item]; break; }
          [rowView addSubview:popup]; accessoryRight -= 140;
        }
        NSString* commandId = NativeString(row[@"shortcutCommandId"],@"");
        if (commandId.length) {
          ShortcutRecorderControl* recorder = [[ShortcutRecorderControl alloc] initWithFrame:NSMakeRect(accessoryRight-92,(thisRowHeight-28)/2,92,28)];
          recorder.compactKeycaps = YES; recorder.commandId = commandId; recorder.title = NativeString(row[@"shortcutDisplay"],@"");
          recorder.accessibilityLabel = [label stringByAppendingString:@" shortcut"]; [rowView addSubview:recorder];
        }
      } else {
        // Info row: label on left, value + control on right
        NSTextField* labelField = [self makePrimaryLabel:label];
        labelField.font = [NSFont systemFontOfSize:13];
        labelField.frame = NSMakeRect(textPadding, labelY, textWidthForRow(row), 18.0);
        [rowView addSubview:labelField];
        if (captionField) [rowView addSubview:captionField];

        CGFloat rightEdge = contentWidth - cardPaddingH;
        NSString* status = NativeString(row[@"statusAccessory"], @"none");
        BOOL hasStatus = [@[@"loading", @"success"] containsObject:status];
        if (hasStatus || [row[@"reserveStatusAccessory"] boolValue]) {
          NSRect statusFrame = NSMakeRect(rightEdge-16, floor((thisRowHeight-16)/2), 16, 16);
          if ([status isEqual:@"loading"]) {
            NSProgressIndicator* spinner = [[NSProgressIndicator alloc] initWithFrame:statusFrame];
            spinner.identifier = NativeString(row[@"id"], @"loading");
            spinner.style = NSProgressIndicatorStyleSpinning;
            spinner.controlSize = NSControlSizeSmall;
            spinner.indeterminate = YES;
            spinner.displayedWhenStopped = NO;
            spinner.usesThreadedAnimation = YES;
            spinner.accessibilityLabel = label;
            [rowView addSubview:spinner];
            [spinner startAnimation:nil];
          } else if ([status isEqual:@"success"]) {
            NSImageView* check = [[NSImageView alloc] initWithFrame:statusFrame];
            check.image = [NSImage imageWithSystemSymbolName:@"checkmark.circle.fill" accessibilityDescription:@"Complete"];
            check.contentTintColor = NSColor.systemGreenColor;
            check.identifier = NativeString(row[@"id"], @"success");
            [rowView addSubview:check];
          }
          rightEdge -= 24;
        }

        if (segmentOptions.count > 0) {
          // Segmented control: a short, mutually exclusive choice (e.g.
          // Queue | Steer) reads faster than a popup and shows every option.
          NSMutableArray<NSString*>* segmentLabels = [NSMutableArray array];
          NSMutableArray* segmentPayloads = [NSMutableArray array];
          NSInteger selectedSegment = -1;
          for (NSDictionary* option in segmentOptions) {
            NSString* optionLabel = NativeString(DictionaryValue(option, @"label"), @"");
            if (optionLabel.length == 0) continue;
            [segmentLabels addObject:optionLabel];
            [segmentPayloads addObject:ActionPayloadForRow(option) ?: @{@"type" : @"noop"}];
            id selectedValue = DictionaryValue(option, @"selected");
            if (selectedSegment < 0 && [selectedValue respondsToSelector:@selector(boolValue)] && [selectedValue boolValue]) {
              selectedSegment = (NSInteger)segmentLabels.count - 1;
            }
          }
          if (segmentLabels.count > 0) {
            BOOL sidebarPosition = [row[@"id"] isEqual:@"sidebar-position"];
            Class controlClass = sidebarPosition ? RadiusSidebarPositionControl.class : RadiusSettingsSegmentedControl.class;
            NSSegmentedControl* segmented =
              [controlClass segmentedControlWithLabels:segmentLabels
                                          trackingMode:NSSegmentSwitchTrackingSelectOne
                                                target:self
                                                action:@selector(settingsSegmentSelectionChanged:)];
            segmented.segmentStyle = NSSegmentStyleRounded;
            segmented.controlSize = NSControlSizeRegular;
            segmented.font = [NSFont systemFontOfSize:13];
            segmented.identifier = [NSString stringWithFormat:@"%@:%@",self.selectedPaneId ?: @"rows",row[@"id"] ?: label];
            segmented.accessibilityLabel = label;
            segmented.accessibilityHelp = caption;
            segmented.toolTip = caption;
            CGFloat segmentWidth = segmentWidthForRow(row);
            for (NSUInteger segmentIndex = 0; segmentIndex < segmentLabels.count; segmentIndex++) {
              [segmented setWidth:segmentWidth forSegment:(NSInteger)segmentIndex];
            }
            CGFloat controlWidth = segmentWidth * (CGFloat)segmentLabels.count + 6.0;
            CGFloat height = sidebarPosition ? 90 : 32;
            segmented.frame = NSMakeRect(rightEdge - controlWidth, floor((thisRowHeight - height) / 2), controlWidth, height);
            segmented.selectedSegment = selectedSegment;
            segmented.enabled = !row[@"enabled"] || [row[@"enabled"] boolValue];
            objc_setAssociatedObject(segmented, kSegmentPayloadsKey, segmentPayloads, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
            [rowView addSubview:segmented];
            if ([row[@"id"] isEqual:@"theme-preference"]) self.appearancePicker = segmented;
            rightEdge = rightEdge - controlWidth - 8.0;
          }
        }

        if (menuOptions.count > 0) {
          CGFloat popupWidth = MIN(210.0, MAX(132.0, innerWidth * 0.48));
          NSPopUpButton* popup = [[RadiusSettingsPopUpButton alloc] initWithFrame:NSMakeRect(rightEdge - popupWidth, centerY - 5.0, popupWidth, 26.0) pullsDown:NO];
          popup.enabled = !row[@"enabled"] || [row[@"enabled"] boolValue];
          popup.target = self;
          popup.action = @selector(settingsPopupSelectionChanged:);
          popup.controlSize = NSControlSizeRegular;
          popup.bordered = NO;
          popup.accessibilityLabel = label;
          popup.font = [NSFont systemFontOfSize:13];
          popup.imagePosition = NSImageLeft;
          popup.imageScaling = NSImageScaleProportionallyDown;
          [popup removeAllItems];
          popup.menu.autoenablesItems = NO;
          if ([popup.menu respondsToSelector:@selector(setShowsStateColumn:)]) {
            [popup.menu setShowsStateColumn:NO];
          }

          NSInteger selectedIndex = -1;
          for (NSUInteger optionIndex = 0; optionIndex < menuOptions.count; optionIndex++) {
            NSDictionary* option = menuOptions[optionIndex];
            NSString* optionLabel = NativeString(DictionaryValue(option, @"label"), @"");
            if (optionLabel.length == 0) continue;
            id separatorBefore = DictionaryValue(option, @"separatorBefore");
            if (popup.numberOfItems > 0 && [separatorBefore respondsToSelector:@selector(boolValue)] &&
                [separatorBefore boolValue]) {
              [popup.menu addItem:[NSMenuItem separatorItem]];
            }
            [popup addItemWithTitle:optionLabel];
            NSMenuItem* item = popup.lastItem;
            item.toolTip = NativeString(option[@"description"], @"");
            item.enabled = ![option[@"disabled"] boolValue];
            if (NativeArray(option[@"children"]).count) item.submenu = [self settingsSubmenuForOptions:option[@"children"]];
            NSImage* itemImage = [self settingsMenuIconImageForOption:option label:optionLabel];
            if (itemImage) {
              item.image = itemImage;
            }
            NSDictionary* optionActionPayload = ActionPayloadForRow(option);
            if (optionActionPayload) {
              objc_setAssociatedObject(item, kActionPayloadKey, optionActionPayload, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
            }
            id selectedValue = DictionaryValue(option, @"selected");
            if (selectedIndex < 0 && [selectedValue respondsToSelector:@selector(boolValue)] && [selectedValue boolValue]) {
              selectedIndex = popup.numberOfItems - 1;
            }
          }

          if (selectedIndex >= 0) {
            [popup selectItemAtIndex:selectedIndex];
          } else if (value.length > 0) {
            [popup selectItemWithTitle:value];
          }
          for (NSMenuItem* item in popup.itemArray) {
            item.state = NSControlStateValueOff;
          }

          [rowView addSubview:popup];
          rightEdge = rightEdge - popupWidth - 8.0;
        }

        if (buttonLabel.length > 0) {
          NSButton* btn = [self makeButton:buttonLabel action:@selector(performNativeRowAction:)];
          objc_setAssociatedObject(btn, kActionPayloadKey, actionPayload, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
          CGFloat btnWidth = MAX(80.0, btn.frame.size.width + 12.0);
          btn.frame = NSMakeRect(rightEdge - btnWidth, floor((thisRowHeight - RadiusSettingsControlHeight) / 2), btnWidth, RadiusSettingsControlHeight);
          btn.enabled = actionPayload != nil && (!row[@"buttonEnabled"] || [row[@"buttonEnabled"] boolValue]);
          if ([btn isKindOfClass:RadiusSettingsActionButton.class]) ((RadiusSettingsActionButton*)btn).prominent = [row[@"prominent"] boolValue] || [row[@"buttonStyle"] isEqual:@"primary"];
          [rowView addSubview:btn];
          rightEdge = rightEdge - btnWidth - 8.0;
        }

        if (value.length > 0 && menuOptions.count == 0 && segmentOptions.count == 0) {
          NSTextField* valueField = [self makeSecondaryLabel:value];
          valueField.alignment = NSTextAlignmentRight;
          valueField.lineBreakMode = NSLineBreakByTruncatingTail;
          CGFloat valueX = cardPaddingH + innerWidth * 0.5 + 8.0;
          valueField.frame = NSMakeRect(valueX, centerY, rightEdge - valueX, 18.0);
          [rowView addSubview:valueField];
        }

        if (captionField) {
          // Let the caption run up to the trailing controls instead of a fixed share.
          NSRect captionFrame = captionField.frame;
          captionFrame.size.width = textWidthForRow(row);
          captionField.frame = captionFrame;
        }
      }

      rowY += thisRowHeight;
    }

    y += cardHeight + RadiusSettingsStackGap;
  }

  [self.paneContainer setFrameSize:NSMakeSize(self.paneContainer.frame.size.width, y + 16.0)];
}

static NSColor* HexColor(unsigned int hex) {
  return [NSColor colorWithRed:((hex >> 16) & 0xFF) / 255.0
                         green:((hex >> 8) & 0xFF) / 255.0
                          blue:(hex & 0xFF) / 255.0
                         alpha:1.0];
}

// Parses a CSS-style "#RRGGBB" hex string into an NSColor. Returns the fallback
// when the input is missing, malformed, or carries an unsupported alpha component.
static NSColor* HexStringColor(NSString* hexString, NSColor* fallback) {
  if (![hexString isKindOfClass:[NSString class]] || hexString.length == 0) {
    return fallback;
  }
  NSString* trimmed = [hexString stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  if ([trimmed hasPrefix:@"#"]) {
    trimmed = [trimmed substringFromIndex:1];
  }
  if (trimmed.length != 6) {
    return fallback;
  }
  unsigned int hex = 0;
  NSScanner* scanner = [NSScanner scannerWithString:trimmed];
  if (![scanner scanHexInt:&hex]) {
    return fallback;
  }
  return HexColor(hex);
}

- (NSImage*)settingsMenuIconImageForOption:(NSDictionary*)option label:(NSString*)label {
  NSString* iconPath = NativeString(DictionaryValue(option, @"iconPath"), @"");
  NSString* systemSymbol = NativeString(DictionaryValue(option, @"systemSymbol"), @"");
  NSString* plateColorHex = NativeString(DictionaryValue(option, @"iconPlateColor"), @"");

  NSImage* sourceImage = nil;
  if (iconPath.length > 0) {
    NSData* iconData = [NSData dataWithContentsOfFile:iconPath];
    sourceImage = iconData ? [[NSImage alloc] initWithData:iconData] : [[NSImage alloc] initWithContentsOfFile:iconPath];
  }

  if (!sourceImage && systemSymbol.length > 0) {
    sourceImage = [NSImage imageWithSystemSymbolName:systemSymbol accessibilityDescription:label];
    [sourceImage setTemplate:YES];
  }

  if (!sourceImage) return nil;

  return [self settingsMenuIconImageFromSourceImage:sourceImage
                                              label:label
                                      plateColorHex:plateColorHex];
}

- (NSImage*)settingsMenuIconImageForAgentLogo:(NSString*)agentId label:(NSString*)label {
  NSImage* sourceImage = AgentLogoImage(agentId);
  if (!sourceImage) return nil;

  return [self settingsMenuIconImageFromSourceImage:sourceImage
                                              label:label
                                      plateColorHex:@""];
}

- (NSImage*)settingsMenuIconImageFromSourceImage:(NSImage*)sourceImage
                                           label:(NSString*)label
                                   plateColorHex:(NSString*)plateColorHex {
  if (!sourceImage) return nil;

  // The trim is expressed as a fromRect crop on the ORIGINAL image, and the
  // canvas is a drawing-handler image, so vector (SVG / SF Symbol) sources
  // re-rasterize at the menu's backing scale on every draw. A lockFocus canvas
  // over a CGImage-trimmed source bakes a ~24px 1x bitmap that upscales blurry
  // on Retina.
  NSRect contentRect = [self contentRectByTrimmingTransparentPadding:sourceImage];
  const CGFloat iconBoxSize = 16.0;
  const CGFloat canvasWidth = 20.0;
  NSColor* plateColor = plateColorHex.length > 0 ? HexStringColor(plateColorHex, nil) : nil;

  CGFloat sourceWidth = contentRect.size.width > 0 ? contentRect.size.width : iconBoxSize;
  CGFloat sourceHeight = contentRect.size.height > 0 ? contentRect.size.height : iconBoxSize;
  CGFloat maxIconSize = plateColor ? 10.0 : 13.0;
  CGFloat scale = MIN(maxIconSize / sourceWidth, maxIconSize / sourceHeight);
  CGFloat drawWidth = floor(sourceWidth * scale);
  CGFloat drawHeight = floor(sourceHeight * scale);
  NSRect drawRect = NSMakeRect(
    floor((iconBoxSize - drawWidth) / 2.0),
    floor((iconBoxSize - drawHeight) / 2.0),
    drawWidth,
    drawHeight);

  return [NSImage imageWithSize:NSMakeSize(canvasWidth, iconBoxSize)
                        flipped:NO
                 drawingHandler:^BOOL(NSRect dstRect) {
    (void)dstRect;
    if (plateColor) {
      NSBezierPath* plate = [NSBezierPath bezierPathWithRoundedRect:NSMakeRect(1.0, 1.0, 14.0, 14.0)
                                                            xRadius:3.5
                                                            yRadius:3.5];
      [plateColor setFill];
      [plate fill];
    }
    [sourceImage drawInRect:drawRect
                   fromRect:contentRect
                  operation:NSCompositingOperationSourceOver
                   fraction:1.0
             respectFlipped:YES
                      hints:@{NSImageHintInterpolation : @(NSImageInterpolationHigh)}];
    return YES;
  }];
}

// Content bounds of the image with transparent padding trimmed, in the
// image's own point coordinate space (bottom-left origin, matching
// -drawInRect:fromRect:). The raster probe is only used to MEASURE alpha
// bounds — the caller keeps drawing the original (possibly vector) image, so
// no resolution is baked in here.
- (NSRect)contentRectByTrimmingTransparentPadding:(NSImage*)image {
  NSSize pointSize = image.size;
  NSRect fullRect = NSMakeRect(0, 0, pointSize.width, pointSize.height);
  if (pointSize.width <= 0.0 || pointSize.height <= 0.0) return NSZeroRect;

  CGImageRef cgImage = [image CGImageForProposedRect:NULL context:nil hints:nil];
  if (!cgImage) return fullRect;

  size_t width = CGImageGetWidth(cgImage);
  size_t height = CGImageGetHeight(cgImage);
  if (width == 0 || height == 0) return fullRect;

  size_t bytesPerPixel = 4;
  size_t bytesPerRow = width * bytesPerPixel;
  NSMutableData* pixelData = [NSMutableData dataWithLength:height * bytesPerRow];
  CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
  CGBitmapInfo bitmapInfo = kCGBitmapByteOrder32Big | (CGBitmapInfo)kCGImageAlphaPremultipliedLast;
  CGContextRef context = CGBitmapContextCreate(pixelData.mutableBytes,
    width,
    height,
    8,
    bytesPerRow,
    colorSpace,
    bitmapInfo);
  CGColorSpaceRelease(colorSpace);
  if (!context) return fullRect;

  CGContextClearRect(context, CGRectMake(0, 0, width, height));
  CGContextDrawImage(context, CGRectMake(0, 0, width, height), cgImage);

  // Buffer row 0 is the TOP scanline of the rendered image.
  UInt8* pixels = (UInt8*)pixelData.mutableBytes;
  NSInteger minX = (NSInteger)width;
  NSInteger minY = (NSInteger)height;
  NSInteger maxX = -1;
  NSInteger maxY = -1;
  for (NSInteger y = 0; y < (NSInteger)height; y++) {
    for (NSInteger x = 0; x < (NSInteger)width; x++) {
      UInt8 alpha = pixels[y * (NSInteger)bytesPerRow + x * (NSInteger)bytesPerPixel + 3];
      if (alpha <= 10) continue;
      minX = MIN(minX, x);
      minY = MIN(minY, y);
      maxX = MAX(maxX, x);
      maxY = MAX(maxY, y);
    }
  }
  CGContextRelease(context);

  if (maxX < minX || maxY < minY) return fullRect;
  NSInteger padding = MAX(1, (NSInteger)round(MIN(width, height) * 0.03));
  minX = MAX(0, minX - padding);
  minY = MAX(0, minY - padding);
  maxX = MIN((NSInteger)width - 1, maxX + padding);
  maxY = MIN((NSInteger)height - 1, maxY + padding);
  if ((maxX - minX + 1) >= (NSInteger)width - 1 && (maxY - minY + 1) >= (NSInteger)height - 1) {
    return fullRect;
  }

  // Convert scan-space pixels (top-left origin) to image points (bottom-left
  // origin) so the rect can be used directly as a fromRect.
  CGFloat scaleX = pointSize.width / (CGFloat)width;
  CGFloat scaleY = pointSize.height / (CGFloat)height;
  return NSMakeRect(
    (CGFloat)minX * scaleX,
    ((CGFloat)height - (CGFloat)(maxY + 1)) * scaleY,
    (CGFloat)(maxX - minX + 1) * scaleX,
    (CGFloat)(maxY - minY + 1) * scaleY);
}
