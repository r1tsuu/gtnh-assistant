package dev.gtnhassistant.client;

import com.hfstudio.guidenh.guide.PageAnchor;
import com.hfstudio.guidenh.guide.internal.GuideScreen;
import java.util.function.Consumer;
import net.minecraft.client.gui.GuiScreen;
import net.minecraft.util.ResourceLocation;

/** GuideNH's own screen on one of our pages. */
final class PageScreen extends GuideScreen {
    final Pages.Page page;
    /** The chat, when the page was opened from there. Closing the page goes back to it. */
    final GuiScreen from;

    private final ResourceLocation guide;
    private final Consumer<String> open;

    /** @param open takes the ID of another page, when it's picked in the sidebar */
    PageScreen(AssistantGuide guide, GuiScreen from, Consumer<String> open) {
        super(guide, PageAnchor.page(guide.pageId), from);
        this.from = from;
        this.guide = guide.id;
        this.open = open;
        page = guide.page;
        // GuideNH pins it open for a guide outside its list.
        getNavBar().setPinned(false);
    }

    @Override
    public void navigateTo(PageAnchor anchor) {
        if (anchor != null && anchor.pageId().getResourceDomain().equals(AssistantGuide.OTHERS))
            open.accept(anchor.pageId().getResourcePath());
        else super.navigateTo(anchor);
    }

    /** A screen made for a guide outside GuideNH's list never finishes loading pages of the ones in it. */
    @Override
    public void navigateTo(ResourceLocation other, PageAnchor anchor) {
        if (other == null || other.equals(guide)) navigateTo(anchor);
        else GuideScreen.open(other, anchor);
    }
}
