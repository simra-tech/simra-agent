// Test bench of the acc block: one output line for each stimulus word {en, a, b}.
`timescale 1ns/1ps
module tb;
    reg clk = 0;
    reg rst_n = 0;
    reg en = 0;
    reg [15:0] a = 0;
    reg [15:0] b = 0;
    wire [31:0] y;
    reg [32:0] stim [0:4095];
    integer i, f;

    acc dut (.clk(clk), .rst_n(rst_n), .en(en), .a(a), .b(b), .y(y));
    always #5 clk = ~clk;

    initial begin
        $readmemh("tb/stim.hex", stim);
        f = $fopen("out/result.txt", "w");
        repeat (2) @(posedge clk);
        #1 rst_n = 1;
        // The stimulus ends at the first word that the file does not define.
        for (i = 0; i < 4096 && stim[i] !== 33'hx; i = i + 1) begin
            {en, a, b} = stim[i];
            @(posedge clk);
            #1 $fdisplay(f, "%08x", y);
        end
        $fclose(f);
        $finish;
    end
endmodule
